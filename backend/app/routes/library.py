# MANUTENÇÃO: API da biblioteca pessoal: a identidade vem da autenticação, não de um proprietário enviado pelo cliente.
# MANUTENÇÃO: expected_version implementa concorrência otimista; HTTP 409 indica versão remota diferente.
# MANUTENÇÃO: Contribuição comunitária ocorre na criação elegível e quando a música é COMPLETADA
# MANUTENÇÃO: (ganha Letra + Cifras com mesmo título, artista e tom). Demais edições permanecem pessoais.
from __future__ import annotations

import hashlib
import json
import os
import uuid
from datetime import datetime, timezone

from flask import Blueprint, current_app, g, jsonify, request

from ..database import db
from ..errors import ApiError
from ..models import ExternalIdentity, PersonalSong
from ..services.collaboration_auth import authenticated
from ..services.shared_songs_service import SharedSongService, dedupe_titles, normalize_text

blueprint = Blueprint("library", __name__, url_prefix="/api/library/songs")
MAX_ITEMS = 500
MAX_SONG_BYTES = 750_000


def _safe_id(value):
    return hashlib.sha256(str(value or "").encode("utf-8")).hexdigest()[:16]


def _payload(value):
    if not isinstance(value, dict):
        raise ApiError("musica_invalida", "A música precisa ser um objeto válido.", 400)
    try:
        size = len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    except (TypeError, ValueError) as error:
        raise ApiError("musica_invalida", "A música contém dados inválidos.", 400) from error
    if size > MAX_SONG_BYTES:
        raise ApiError("musica_muito_grande", "A música excede o limite permitido.", 413)
    if not str(value.get("title") or "").strip():
        raise ApiError("titulo_obrigatorio", "A música precisa de um título.", 400)
    from ..services.song_metadata import repair_tree
    return repair_tree(value)


def _client_id(value):
    result = str(value or "").strip()
    if not result or len(result) > 160:
        raise ApiError("client_id_invalido", "O identificador local da música é inválido.", 400)
    return result


def _serialize(song):
    return {"id": song.id, "clientId": song.client_id, "songData": song.song_data,
            "version": song.version, "updatedAt": song.updated_at.isoformat(), "deletedAt": song.deleted_at.isoformat() if song.deleted_at else None}


def _track(shared_song):
    """Guarda os títulos que entraram no catálogo nesta requisição para checar duplicatas após o commit."""
    if shared_song is not None:
        g.setdefault("catalog_titles", set()).add(shared_song.normalized_title)


def _dedupe_catalog():
    titles = g.pop("catalog_titles", None)
    if titles:
        dedupe_titles(titles)


def _upsert(client_id, song_data, expected_version=None):
    # MANUTENÇÃO: O filtro por proprietário é obrigatório mesmo quando o client_id existe em outra conta.
    song = PersonalSong.query.filter_by(owner_user_id=g.current_user.id, client_id=client_id).first()
    if song and expected_version is not None:
        try:
            matches = int(expected_version) == song.version
        except (TypeError, ValueError):
            matches = False
        if not matches:
            raise ApiError("conflito_versao", "Existe uma versão mais recente desta música.", 409)
    if song is None:
        song = PersonalSong(id=str(uuid.uuid4()), owner_user_id=g.current_user.id, client_id=client_id,
                            song_data=song_data, version=1)
        db.session.add(song)
        _track(SharedSongService.contribute(song_data, g.current_user.id))
        # MANUTENÇÃO: A elegibilidade por origem é responsabilidade do serviço; não repita esta contribuição nas edições.
        return song, "created"
    if song.song_data == song_data and song.deleted_at is None:
        return song, "existing"
    if song.deleted_at is None and SharedSongService.is_completion(song.song_data, song_data):
        _track(SharedSongService.contribute_completion(song_data, g.current_user.id))
    song.song_data, song.deleted_at, song.version = song_data, None, song.version + 1
    song.updated_at = datetime.now(timezone.utc)
    # Outras edições (título, artista, tom, letra de música já completa) são pessoais.
    return song, "updated"


@blueprint.get("")
@authenticated
def list_songs():
    if request.args.get("fields") == "versions":
        # Resposta leve: só identificação e versão de cada música, sem o conteúdo. O app compara com o que já
        # tem e baixa (POST /fetch) só as músicas novas ou alteradas (diagnóstico no celular, 09/12/2026).
        rows = (db.session.query(PersonalSong.id, PersonalSong.client_id, PersonalSong.version, PersonalSong.updated_at, PersonalSong.deleted_at)
                .filter(PersonalSong.owner_user_id == g.current_user.id).order_by(PersonalSong.updated_at).all())
        db.session.commit()
        return jsonify({"versionsOnly": True, "songs": [
            {"id": row.id, "clientId": row.client_id, "version": row.version, "updatedAt": row.updated_at.isoformat(),
             "deletedAt": row.deleted_at.isoformat() if row.deleted_at else None} for row in rows]}), 200
    values = PersonalSong.query.filter_by(owner_user_id=g.current_user.id).order_by(PersonalSong.updated_at).all()
    db.session.commit()
    return jsonify({"songs": [_serialize(song) for song in values]}), 200


@blueprint.post("/fetch")
@authenticated
def fetch_songs():
    payload = request.get_json(silent=True)
    client_ids = payload.get("clientIds") if isinstance(payload, dict) else None
    if not isinstance(client_ids, list) or len(client_ids) > MAX_ITEMS:
        raise ApiError("lista_invalida", "Envie de 0 a 500 identificadores de músicas.", 400)
    wanted = {_client_id(value) for value in client_ids}
    if not wanted:
        return jsonify({"songs": []}), 200
    values = (PersonalSong.query.filter(PersonalSong.owner_user_id == g.current_user.id, PersonalSong.client_id.in_(wanted))
              .order_by(PersonalSong.updated_at).all())
    db.session.commit()
    return jsonify({"songs": [_serialize(song) for song in values]}), 200


@blueprint.get("/diagnostics")
@authenticated
def library_diagnostics():
    values = PersonalSong.query.filter_by(owner_user_id=g.current_user.id).order_by(PersonalSong.created_at).all()
    identities = ExternalIdentity.query.filter_by(user_id=g.current_user.id).order_by(ExternalIdentity.provider).all()
    records = [{
        "id": song.id,
        "clientId": song.client_id,
        "localSongId": song.song_data.get("id") if isinstance(song.song_data, dict) else None,
        "title": song.song_data.get("title") if isinstance(song.song_data, dict) else None,
        "artist": song.song_data.get("artist") if isinstance(song.song_data, dict) else None,
        "version": song.version,
        "createdAt": song.created_at.isoformat(),
        "updatedAt": song.updated_at.isoformat(),
        "deletedAt": song.deleted_at.isoformat() if song.deleted_at else None,
    } for song in values]
    return jsonify({
        "active": sum(1 for song in values if song.deleted_at is None),
        "deleted": sum(1 for song in values if song.deleted_at is not None),
        "auth": {
            "provider": getattr(g, "auth_provider", None),
            "resolvedUserHash": _safe_id(g.current_user.id),
            "subjectHash": _safe_id(getattr(g, "external_subject", None)) if getattr(g, "external_subject", None) else None,
            "identities": [{"provider": identity.provider, "subjectHash": _safe_id(identity.subject)} for identity in identities],
        },
        "backend": {
            "environment": os.getenv("RAILWAY_ENVIRONMENT_NAME") or current_app.config.get("ENV") or "unknown",
            "service": os.getenv("RAILWAY_SERVICE_NAME") or "unknown",
            "buildCommit": (os.getenv("RAILWAY_GIT_COMMIT_SHA") or os.getenv("GIT_COMMIT") or "unknown")[:40],
            "databaseDialect": db.engine.dialect.name,
        },
        "records": records,
    }), 200


@blueprint.put("/<path:client_id>")
@authenticated
def put_song(client_id):
    body = request.get_json(silent=True) or {}
    song, outcome = _upsert(_client_id(client_id), _payload(body.get("songData")), body.get("expectedVersion"))
    db.session.commit()
    payload = _serialize(song)
    _dedupe_catalog()
    return jsonify({"outcome": outcome, "song": payload}), 200 if outcome != "created" else 201


@blueprint.post("/sync")
@authenticated
def sync_songs():
    body = request.get_json(silent=True) or {}
    items = body.get("items")
    if not isinstance(items, list) or len(items) > MAX_ITEMS:
        raise ApiError("lote_invalido", "Envie uma lista com no máximo 500 músicas.", 400)
    results = []
    for item in items:
        client_id = str(item.get("clientId") or "") if isinstance(item, dict) else ""
        try:
            if not isinstance(item, dict):
                raise ApiError("musica_invalida", "A música precisa ser um objeto válido.", 400)
            with db.session.begin_nested():
                song, outcome = _upsert(_client_id(client_id), _payload(item.get("songData")), item.get("expectedVersion"))
                db.session.flush()
                results.append({"clientId": client_id, "outcome": outcome, "song": _serialize(song)})
        except ApiError as error:
            results.append({"clientId": client_id, "outcome": "failed", "error": error.code})
    db.session.commit()
    _dedupe_catalog()
    return jsonify({"results": results}), 200


@blueprint.delete("/<path:client_id>")
@authenticated
def delete_song(client_id):
    song = PersonalSong.query.filter_by(owner_user_id=g.current_user.id, client_id=_client_id(client_id)).first()
    if song is None or song.deleted_at is not None:
        return "", 204
    expected_version = request.args.get("expectedVersion")
    if expected_version is not None:
        try:
            matches = int(expected_version) == song.version
        except (TypeError, ValueError):
            matches = False
        if not matches:
            raise ApiError("conflito_versao", "A música mudou durante a exclusão. Tente novamente para preservar a nova edição.", 409)
    song.deleted_at, song.version = datetime.now(timezone.utc), song.version + 1
    db.session.commit()
    return "", 204
