# MANUTENÇÃO: API dos eventos e repertórios compartilhados; valida dados e aplica permissões no servidor.
# MANUTENÇÃO: Preservar a distinção entre ações do líder, acesso dos integrantes e variantes pessoais.
from __future__ import annotations

import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from flask import Blueprint, current_app, g, jsonify, request
from sqlalchemy import case, inspect, or_
from sqlalchemy.exc import IntegrityError

from ..database import db
from .. import limiter
from ..errors import ApiError
from ..models import (
    CollaborationUser,
    UserHandle,
    ProfileAvatar,
    ProfileInstrument,
    ContextAcknowledgement,
    Band,
    BandMember,
    Event,
    EventInvitation,
    DirectEventInvitation,
    EventChange,
    EventMessage,
    ExternalIdentity,
    EventMember,
    EventRepertoireItem,
    PersonalRepertoireOverride,
    UserAccessToken,
)
from ..services.collaboration_auth import authenticated, issue_access_token, token_digest
from ..services.preparation_receipts import (
    StaleRevision,
    ReceiptConflict,
    content_identity,
    mark_reviewed,
    serialize_preparation,
    serialize_receipt,
)


blueprint = Blueprint("events", __name__, url_prefix="/api/collaboration")


@blueprint.after_request
def _send_push_notifications(response):
    from ..services.push_notifications import flush_request_queue
    return flush_request_queue(response)
AUDIT_ONLY_PREFIX = "audit."
MEMBERSHIP_NOTICE_BOUNDARY = "audit.event.member.notice_boundary"


@blueprint.get("/capabilities")
def collaboration_capabilities():
    response = jsonify({"eventSongData": 1, "catalogContribution": "initial-online-upload-only", "textManualPrivate": True, "personalEditsPrivate": True})
    response.headers["Cache-Control"] = "no-store"
    return response

IDENTIFIER = re.compile(r"^[A-Za-z0-9_.:-]{3,120}$")
CONTEXT_ACTION_TYPES = {"REVIEW_CHANGED_SONG", "START_PREPARATION", "CONTINUE_PREPARATION", "ENTER_STAGE_MODE"}
# Formato canônico de UUID (8-4-4-4-12 hex) — é o formato que o Supabase usa
# para `subject`. Reservado: um id de CollaborationUser criado por aqui nunca
# pode ter essa forma, senão um cliente poderia registrar antecipadamente um
# id que mais tarde coincida com o `subject` de uma conta Supabase real que
# ainda não logou (collaboration_auth.py reaproveita `subject` como user_id
# na ausência de ExternalIdentity). Outros formatos de id (os usados hoje
# pelo ROUDY, como "user_"+hex ou nomes livres) continuam sem restrição.
CANONICAL_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def _json() -> dict:
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        raise ApiError("entrada_invalida", "Envie um objeto JSON válido.", 400)
    return payload


def _text(value, maximum: int, field: str, required: bool = False) -> str:
    result = str(value or "").strip()
    if required and not result:
        raise ApiError("entrada_invalida", f"O campo {field} é obrigatório.", 400)
    if len(result) > maximum:
        raise ApiError("entrada_invalida", f"O campo {field} excede {maximum} caracteres.", 400)
    return result


def _avatar_url(value) -> str | None:
    """Foto de perfil é opcional: aceita só link https de até 500 caracteres.

    Fotos enviadas pelo aparelho ficam salvas como `data:image/...;base64`,
    que passam de 500 caracteres. Em vez de recusar o evento inteiro,
    descartamos a foto e o app mostra as iniciais do membro.
    """
    result = str(value or "").strip()
    if not result.startswith("https://") or len(result) > 500:
        return None
    return result


def _identifier(value, field: str, fallback: str | None = None) -> str:
    result = str(value or fallback or "").strip()
    if not IDENTIFIER.fullmatch(result):
        raise ApiError("entrada_invalida", f"O campo {field} possui um identificador inválido.", 400)
    return result


def _expected_version(payload: dict, current: int) -> None:
    value = payload.get("remoteVersion")
    if value is None:
        return
    try:
        expected = int(value)
    except (TypeError, ValueError):
        raise ApiError("entrada_invalida", "remoteVersion precisa ser um número inteiro.", 400) from None
    if expected != current:
        raise ApiError("versao_desatualizada", "O repertório foi alterado por outra sessão. Recarregue antes de salvar.", 409)


def _location_payload(payload: dict) -> dict:
    raw = payload.get("eventLocation")
    if raw in (None, ""):
        return {
            "name": "", "formattedAddress": "", "street": "", "streetNumber": "",
            "district": "", "city": "", "state": "", "postalCode": "", "country": "",
            "latitude": None, "longitude": None, "placeId": "", "provider": "",
        }
    if not isinstance(raw, dict):
        raise ApiError("entrada_invalida", "eventLocation precisa ser um objeto.", 400)
    latitude, longitude = raw.get("latitude"), raw.get("longitude")
    if (latitude is None) != (longitude is None):
        raise ApiError("coordenadas_invalidas", "Latitude e longitude devem ser informadas juntas.", 400)
    if latitude is not None:
        try:
            latitude, longitude = float(latitude), float(longitude)
        except (TypeError, ValueError):
            raise ApiError("coordenadas_invalidas", "Latitude e longitude precisam ser números.", 400) from None
        if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
            raise ApiError("coordenadas_invalidas", "As coordenadas informadas são inválidas.", 400)
    return {
        "name": _text(raw.get("name"), 200, "eventLocation.name"),
        "formattedAddress": _text(raw.get("formattedAddress"), 500, "eventLocation.formattedAddress"),
        "street": _text(raw.get("street"), 200, "eventLocation.street"),
        "streetNumber": _text(raw.get("streetNumber"), 40, "eventLocation.streetNumber"),
        "district": _text(raw.get("district"), 160, "eventLocation.district"),
        "city": _text(raw.get("city"), 160, "eventLocation.city"),
        "state": _text(raw.get("state"), 120, "eventLocation.state"),
        "postalCode": _text(raw.get("postalCode"), 40, "eventLocation.postalCode"),
        "country": _text(raw.get("country"), 120, "eventLocation.country"),
        "latitude": latitude,
        "longitude": longitude,
        "placeId": _text(raw.get("placeId"), 240, "eventLocation.placeId"),
        "provider": _text(raw.get("provider"), 40, "eventLocation.provider"),
    }


def _assign_location(event: Event, value: dict) -> None:
    event.location_name = value["name"]
    event.formatted_address = value["formattedAddress"]
    event.location_street = value["street"]
    event.location_street_number = value["streetNumber"]
    event.location_district = value["district"]
    event.location_city = value["city"]
    event.location_state = value["state"]
    event.location_postal_code = value["postalCode"]
    event.location_country = value["country"]
    event.latitude = value["latitude"]
    event.longitude = value["longitude"]
    event.location_place_id = value["placeId"]
    event.location_provider = value["provider"]


def _event_or_404(event_id: str) -> Event:
    event = db.session.get(Event, str(event_id))
    if event is None:
        raise ApiError("evento_nao_encontrado", "O evento não foi encontrado.", 404)
    return event


def _band_id_payload(payload: dict, members: list[dict]) -> str | None:
    raw = str(payload.get("bandId") or "").strip()
    if not raw:
        return None
    band_id = _identifier(raw, "bandId")
    band = db.session.get(Band, band_id)
    if band is None:
        raise ApiError("equipe_nao_encontrada", "A equipe selecionada não foi encontrada.", 404)
    band_members = {item.user_id for item in BandMember.query.filter_by(band_id=band.id).all()}
    if g.current_user.id not in band_members:
        raise ApiError("acesso_negado", "Você não integra a equipe selecionada.", 403)
    outside = [item["id"] for item in members if item["id"] not in band_members]
    if outside:
        raise ApiError("membro_fora_da_equipe", "Todos os participantes do evento precisam integrar a equipe selecionada.", 400)
    return band_id


def _member(event: Event, user_id: str) -> EventMember:
    member = EventMember.query.filter_by(event_id=event.id, user_id=user_id).first()
    if member is None:
        raise ApiError("acesso_negado", "Somente integrantes podem acessar este evento.", 403)
    return member


def _leader(event: Event, user_id: str) -> EventMember:
    member = _member(event, user_id)
    if event.leader_id != user_id:
        raise ApiError("somente_lider", "Somente o líder pode alterar o repertório compartilhado.", 403)
    return member


def _change(event: Event, kind: str, summary: str, *, song_id: str | None = None,
            change_type: str | None = None, before=None, after=None,
            affected_users: list[str] | None = None, audit_only=False) -> None:
    if not audit_only:
        from ..services.push_notifications import queue_event_change
        queue_event_change(event, kind, summary, affected_users)
    db.session.add(EventChange(
        id=str(uuid.uuid4()),
        event_id=event.id,
        actor_id=g.current_user.id,
        actor_name=g.current_user.name,
        kind=AUDIT_ONLY_PREFIX + kind if audit_only else kind,
        summary=summary,
        song_id=song_id,
        change_type=change_type,
        before_value=before,
        after_value=after,
        affected_users=affected_users,
    ))


def _record_membership_notice_boundary(event: Event, members: list[EventMember]) -> None:
    if not members:
        return
    db.session.flush()  # Usa o ID e a data real de cada vínculo recém-criado.
    member_ids = [member.id for member in members]
    # Leia a precisão efetivamente salva, sem depender do timestamp em memória.
    joined = [_utc(created_at).replace(microsecond=0) for (created_at,) in
              db.session.query(EventMember.created_at).filter(EventMember.id.in_(member_ids)).all()]
    # MySQL pode gravar vários registros com a mesma hora até o segundo.
    # Só os IDs que já existiam nesse instante ficam fora do sino.
    previous_ids = [change_id for (change_id,) in db.session.query(EventChange.id).filter(
        EventChange.event_id == event.id, EventChange.created_at >= min(joined),
        EventChange.created_at < max(joined) + timedelta(seconds=1),
        ~EventChange.kind.startswith(AUDIT_ONLY_PREFIX, autoescape=True),
    ).all()]
    _change(event, "event.member.notice_boundary", "registrou o início dos avisos do integrante",
            after={"memberships": member_ids, "previousIds": previous_ids},
            audit_only=True)


def _notification_history(event: Event, user_id: str) -> list[dict]:
    member = next((value for value in event.members if value.user_id == user_id), None)
    start = _utc(member.created_at) if member and member.created_at else None
    boundary = None
    if start:
        for change in reversed(event.changes):
            if change.kind != MEMBERSHIP_NOTICE_BOUNDARY or not isinstance(change.after_value, dict):
                continue
            memberships, previous_ids = change.after_value.get("memberships"), change.after_value.get("previousIds")
            if isinstance(memberships, list) and member.id in memberships and isinstance(previous_ids, list):
                boundary = {value for value in previous_ids if isinstance(value, str)}
                break

    def before_membership(change):
        if start is None:
            return False
        at = _utc(change.created_at)
        if boundary is not None:
            if change.id in boundary:
                return True
            return at < start.replace(microsecond=0)
        # Vínculos anteriores à correção não têm o desempate por ID.
        return at <= start

    visible_changes = [change for change in event.changes if not change.kind.startswith(AUDIT_ONLY_PREFIX)]
    return [{
        "id": item.id,
        "actorId": item.actor_id,
        "actorName": item.actor_name,
        "kind": item.kind,
        "summary": item.summary,
        "songId": item.song_id,
        "changeType": item.change_type,
        "before": item.before_value,
        "after": item.after_value,
        "affectedUsers": item.affected_users or [],
        "createdAt": _iso(item.created_at),
        **({"beforeMembership": True} if before_membership(item) else {}),
    } for item in visible_changes[-50:]]


def _repertoire_edit_snapshot(item):
    return {
        "title": item.shared_title, "artist": item.shared_artist, "key": item.shared_key,
        "capo": item.shared_capo, "notes": item.shared_notes, "chordSheet": item.shared_chord_sheet,
        "sheetKey": (item.vocal_key_state or {}).get("sheetKey") or item.shared_key,
    }


def _record_repertoire_edit(event, item, before, *, metadata_changed=False):
    from ..services.event_change_notices import is_sheet_transposition

    after = _repertoire_edit_snapshot(item)
    fields = [
        ("key", "KEY_CHANGED", "repertoire.key.updated", "o tom oficial"),
        ("capo", "CAPO_CHANGED", "repertoire.capo.updated", "o capotraste"),
        ("chordSheet", "STRUCTURE_CHANGED", "repertoire.structure.updated", "a cifra"),
        ("notes", "PERFORMANCE_NOTES_CHANGED", "repertoire.notes.updated", "as anotações"),
    ]
    changed = [entry for entry in fields if before[entry[0]] != after[entry[0]]]
    title = item.shared_title or "uma música"
    if not changed:
        if metadata_changed or any(before[k] != after[k] for k in ("title", "artist")):
            _change(event, "repertoire.metadata.updated", f"atualizou informações de {title}",
                    song_id=item.song_id, change_type="METADATA_CHANGED")
        return

    labels = {field: label for field, _, _, label in changed}
    if "key" in labels and "chordSheet" in labels and is_sheet_transposition(
        before["chordSheet"] or "", after["chordSheet"] or "",
        before["sheetKey"], after["sheetKey"],
    ):
        del labels["chordSheet"]
    # Todos os detalhes mantêm o antes/depois para o preparo, mas o sino
    # mostra apenas o primeiro registro, com o resumo desta edição.
    if "key" in labels:
        summary = f"alterou o tom oficial de {title} de {before['key'] or '—'} para {after['key'] or '—'}"
        extra = [label for name, label in labels.items() if name != "key"]
        if extra:
            summary += " e ajustou " + " e ".join(extra)
    else:
        summary = "alterou " + " e ".join(labels.values()) + f" de {title}"
    for index, (field, change_type, kind, label) in enumerate(changed):
        old, new = before[field], after[field]
        if field in {"chordSheet", "notes"}:
            old, new = content_identity(old), content_identity(new)
        _change(event, kind, (summary if index == 0 else f"alterou {label} de {title}")[:300],
                song_id=item.song_id, change_type=change_type, before=old, after=new, audit_only=index > 0)


def _iso(value) -> str:
    if value is None:
        return ""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.isoformat()


def _adapt_vocal_keys(event, item_ids=None):
    from ..services.vocal_key_history import adapt_event
    for item, before, after in adapt_event(event, item_ids):
        _change(event, "repertoire.key.vocal_adapted",
                f"adequou automaticamente o tom oficial de {item.shared_title or 'uma música'} de {before or '—'} para {after} pelo histórico vocal",
                song_id=item.song_id, change_type="KEY_CHANGED", before=before, after=after)


def _serialize_message(message: EventMessage) -> dict:
    song = message.poll if message.message_type == "song" else None
    attachment = message.poll if message.message_type in {"playlist", "event", "image", "file"} else None
    return {
        "id": message.id,
        "eventId": message.event_id,
        "type": message.message_type,
        "sender": {"id": message.sender_id, "name": message.sender_name, "avatarUrl": message.sender_avatar_url},
        "content": "" if message.deleted else message.content,
        "replyTo": message.reply_to,
        "poll": message.poll if message.message_type == "poll" else None,
        "song": song,
        "attachment": attachment,
        "audio": message.poll if message.message_type == "audio" and not message.deleted else None,
        "reactions": message.reactions or {},
        "deleted": message.deleted,
        "createdAt": _iso(message.created_at),
        "editedAt": _iso(message.edited_at) if message.edited_at else None,
    }


def _datetime(value, fallback: datetime) -> datetime:
    try:
        parsed = datetime.fromisoformat(str(value or "").replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return fallback


def _restore_legacy_changes(event: Event, payload: dict) -> bool:
    if payload.get("legacyMigration") is not True or not isinstance(payload.get("notifications"), list):
        return False
    restored = False
    seen: set[str] = set()
    for raw in payload["notifications"][-50:]:
        if not isinstance(raw, dict):
            continue
        kind = _text(raw.get("kind"), 80, "notifications.kind") or "event.updated"
        if kind == MEMBERSHIP_NOTICE_BOUNDARY:
            continue  # O início do vínculo é confirmado pelo servidor, não pelo cache.
        change_id = _text(raw.get("id"), 36, "notifications.id") or str(uuid.uuid4())
        if change_id in seen or db.session.get(EventChange, change_id) is not None:
            continue
        seen.add(change_id)
        db.session.add(EventChange(
            id=change_id,
            event_id=event.id,
            actor_id=_text(raw.get("actorId"), 80, "notifications.actorId") or g.current_user.id,
            actor_name=_text(raw.get("actorName"), 120, "notifications.actorName") or g.current_user.name,
            kind=kind,
            summary=_text(raw.get("summary"), 300, "notifications.summary") or "Atualizou o evento",
            song_id=_text(raw.get("songId"), 120, "notifications.songId") or None,
            change_type=_text(raw.get("changeType"), 80, "notifications.changeType") or None,
            before_value=raw.get("before"),
            after_value=raw.get("after"),
            affected_users=raw.get("affectedUsers") if isinstance(raw.get("affectedUsers"), list) else None,
            created_at=_datetime(raw.get("createdAt"), datetime.now(timezone.utc)),
        ))
        restored = True
    return restored


def _serialize_event(event: Event, user_id: str) -> dict:
    from ..models import EventPhoto
    photo_cache = getattr(g, "event_photo_cache", None)
    photo = photo_cache.get(event.id) if photo_cache is not None else db.session.get(EventPhoto, event.id)
    overrides = {
        item.repertoire_item_id: item
        for item in PersonalRepertoireOverride.query.filter_by(event_id=event.id, user_id=user_id).all()
    }
    members = sorted(event.members, key=lambda item: (item.user_id != event.leader_id, item.name.casefold()))
    repertoire = []
    for item in sorted(event.repertoire, key=lambda value: value.position):
        personal = overrides.get(item.id)
        repertoire.append({
            "id": item.id,
            "songId": item.song_id,
            "order": item.position,
            "shared": {
                "title": item.shared_title, "artist": item.shared_artist,
                "key": item.shared_key, "capo": item.shared_capo,
                **({"chordSheetKey": item.vocal_key_state["sheetKey"]} if item.vocal_key_state and item.vocal_key_state.get("sheetKey") else {}),
                **({"songData": item.shared_song_data} if item.shared_song_data else {}),
                "chordSheet": item.shared_chord_sheet, "notes": item.shared_notes,
            },
            "personal": None if personal is None else {
                "title": personal.personal_title,
                "artist": personal.personal_artist,
                "key": personal.personal_key,
                **({"songData": personal.personal_song_data} if personal.personal_song_data else {}),
                "capo": personal.personal_capo,
                "chordSheet": personal.personal_chord_sheet,
                "notes": personal.personal_notes,
                "updatedAt": _iso(personal.updated_at),
            },
            "preparation": serialize_preparation(event, item, user_id),
        })
    return {
        "id": event.id,
        "title": event.title,
        "photoShared": photo is not None,
        "photoUrl": photo.data_url if photo else None,
        "date": event.event_date,
        "time": event.event_time,
        "location": event.location,
        "eventLocation": {
            "name": event.location_name,
            "formattedAddress": event.formatted_address,
            "street": event.location_street,
            "streetNumber": event.location_street_number,
            "district": event.location_district,
            "city": event.location_city,
            "state": event.location_state,
            "postalCode": event.location_postal_code,
            "country": event.location_country,
            "latitude": event.latitude,
            "longitude": event.longitude,
            "placeId": event.location_place_id,
            "provider": event.location_provider,
        } if event.latitude is not None and event.longitude is not None else None,
        "description": event.description,
        "bandId": event.band_id,
        "leaderId": event.leader_id,
        "creatorId": event.creator_id or event.leader_id,
        "remoteVersion": event.version,
        "members": [{
            "id": member.user_id,
            "name": member.name,
            "role": member.role,
            "avatarUrl": member.avatar_url,
            "isLeader": member.user_id == event.leader_id,
            "isCurrentUser": member.user_id == user_id,
        } for member in members],
        "repertoire": repertoire,
        "notifications": _notification_history(event, user_id),
        "permissions": {
            "isMember": any(member.user_id == user_id for member in event.members),
            "canEditShared": event.leader_id == user_id,
        },
        "createdAt": _iso(event.created_at),
        "updatedAt": _iso(event.updated_at),
    }


def _members_payload(payload: dict, actor, drop_unregistered: bool = False) -> tuple[list[dict], str]:
    raw_members = payload.get("members", [])
    if not isinstance(raw_members, list):
        raise ApiError("entrada_invalida", "Membros deve ser uma lista.", 400)
    members: list[dict] = []
    seen: set[str] = set()
    for raw in raw_members:
        if not isinstance(raw, dict):
            raise ApiError("entrada_invalida", "Cada membro deve ser um objeto.", 400)
        user_id = _identifier(raw.get("id"), "members.id")
        if user_id in seen:
            continue
        seen.add(user_id)
        members.append({
            "id": user_id,
            "name": _text(raw.get("name"), 120, "members.name", True),
            "role": _text(raw.get("role"), 80, "members.role") or "Outra",
            "avatarUrl": _avatar_url(raw.get("avatarUrl")),
        })
    if actor.id not in seen:
        members.insert(0, {"id": actor.id, "name": actor.name, "role": "Liderança", "avatarUrl": actor.avatar_url})
    leader_id = _identifier(payload.get("leaderId"), "leaderId", actor.id)
    if leader_id not in {item["id"] for item in members}:
        raise ApiError("lider_invalido", "O líder precisa ser integrante do evento.", 400)
    migration = payload.get("legacyMigration") is True and leader_id == actor.id
    missing = [item["id"] for item in members if db.session.get(CollaborationUser, item["id"]) is None]
    if missing and drop_unregistered and leader_id not in missing:
        # Thiago, 07/12/2026 (diagnóstico no celular): quem excluiu a conta some do servidor, mas continua
        # na cópia da escala nos celulares. Ao salvar, a escala inteira era recusada (membro_nao_registrado)
        # para sempre e as mudanças do líder se perdiam. Na edição, essa pessoa só sai da lista.
        current_app.logger.info("event_update_dropped_unregistered_members count=%d", len(missing))
        members = [item for item in members if item["id"] not in set(missing)]
        missing = []
    if missing and not migration:
        raise ApiError(
            "membro_nao_registrado",
            "Antes de sincronizar, informe o ID exibido no aplicativo de cada integrante.",
            400,
        )
    return members, leader_id


def _event_song_data(value):
    if value is None:
        return None
    from .library import _payload
    fields = {"id", "title", "artist", "key", "capo", "blocos", "editorData", "fullChordSheet", "tablature", "playbackSettings", "bpm", "instrumento", "originalKey", "currentKey", "notes", "artworkUrl", "artworkSource", "youtubeThumbnailUrl", "coverUrl", "youtubeVideoId", "youtubeUrl", "youtubeChannelTitle", "songFormatVersion"}
    if not isinstance(value, dict):
        raise ApiError("musica_invalida", "Cópia da música inválida.", 400)
    return _payload({key: item for key, item in value.items() if key in fields})


def _repertoire_payload(payload: dict) -> list[dict]:
    raw_items = payload.get("repertoire", [])
    if not isinstance(raw_items, list):
        raise ApiError("entrada_invalida", "Repertório deve ser uma lista.", 400)
    values: list[dict] = []
    seen_ids: set[str] = set()
    for index, raw in enumerate(raw_items):
        if not isinstance(raw, dict):
            raise ApiError("entrada_invalida", "Cada item do repertório deve ser um objeto.", 400)
        item_id = _identifier(raw.get("id"), "repertoire.id", f"repertoire_{uuid.uuid4().hex}")
        if item_id in seen_ids:
            raise ApiError("entrada_invalida", "O repertório contém IDs duplicados.", 400)
        seen_ids.add(item_id)
        shared = raw.get("shared") if isinstance(raw.get("shared"), dict) else {}
        values.append({
            "id": item_id,
            "songId": _identifier(raw.get("songId"), "repertoire.songId"),
            "position": index,
            "title": _text(shared.get("title"), 160, "shared.title"),
            "artist": _text(shared.get("artist"), 160, "shared.artist"),
            "key": _text(shared.get("key"), 32, "shared.key"),
            "capo": _text(shared.get("capo"), 20, "shared.capo"),
            "chordSheet": _text(shared.get("chordSheet"), 100000, "shared.chordSheet"),
            "chordSheetKey": _text(shared.get("chordSheetKey"), 32, "shared.chordSheetKey"),
            "notes": _text(shared.get("notes"), 10000, "shared.notes"),
            "songData": _event_song_data(shared.get("songData")),
        })
    return values


def _replace_members(event: Event, members: list[dict]) -> None:
    by_id = {item.user_id: item for item in event.members}
    keep = {item["id"] for item in members}
    for existing in list(event.members):
        if existing.user_id not in keep:
            db.session.delete(existing)
    added = []
    for value in members:
        existing = by_id.get(value["id"])
        if existing is None:
            member = EventMember(event_id=event.id, user_id=value["id"], name=value["name"], role=value["role"], avatar_url=value["avatarUrl"])
            db.session.add(member)
            added.append(member)
        else:
            existing.name = value["name"]
            existing.role = value["role"]
            existing.avatar_url = value["avatarUrl"]
    _record_membership_notice_boundary(event, added)


def _replace_repertoire(event: Event, items: list[dict]) -> None:
    by_id = {item.id: item for item in event.repertoire}
    keep = {item["id"] for item in items}
    for existing in list(event.repertoire):
        if existing.id not in keep:
            _change(event, "repertoire.song.removed", f"removeu {existing.shared_title or 'uma música'} do repertório",
                    song_id=existing.song_id, change_type="SONG_REMOVED",
                    before={"repertoireItemId": existing.id, "songId": existing.song_id}, after=None)
            db.session.delete(existing)
        else:
            existing.position += 100000
    db.session.flush()
    for value in items:
        existing = by_id.get(value["id"])
        if existing is None:
            db.session.add(EventRepertoireItem(
                id=value["id"], event_id=event.id, song_id=value["songId"], position=value["position"],
                shared_title=value["title"], shared_artist=value["artist"], shared_key=value["key"],
                shared_capo=value["capo"], shared_chord_sheet=value["chordSheet"], shared_notes=value["notes"],
                shared_song_data=value["songData"],
                vocal_key_state={"sheetKey": value["chordSheetKey"]} if value["chordSheetKey"] else None,
            ))
            _change(event, "repertoire.song.added", f"adicionou {value['title'] or 'uma música'} ao repertório",
                    song_id=value["songId"], change_type="SONG_ADDED", before=None,
                    after={"repertoireItemId": value["id"], "songId": value["songId"]})
        else:
            from ..services.vocal_key_history import mark_manual_edit
            before = _repertoire_edit_snapshot(existing)
            if existing.song_id != value["songId"]:
                existing.vocal_key_state = {"sheetKey": value["chordSheetKey"]} if value["chordSheetKey"] else None
            else:
                mark_manual_edit(existing, value["key"], value["chordSheet"], value["chordSheetKey"])
            existing.song_id = value["songId"]
            existing.position = value["position"]
            existing.shared_title = value["title"]
            existing.shared_artist = value["artist"]
            existing.shared_key = value["key"]
            existing.shared_capo = value["capo"]
            existing.shared_chord_sheet = value["chordSheet"]
            existing.shared_notes = value["notes"]
            _record_repertoire_edit(event, existing, before)
            if value["songData"] is not None:
                existing.shared_song_data = value["songData"]


@blueprint.post("/users")
def register_user():
    payload = _json()
    user_id = _identifier(payload.get("id"), "id", f"user_{uuid.uuid4().hex}")
    if CANONICAL_UUID.fullmatch(user_id):
        raise ApiError("identificador_reservado", "Este formato de identificador é reservado para contas autenticadas.", 400)
    if db.session.get(CollaborationUser, user_id) is not None:
        raise ApiError("usuario_existente", "Este perfil já foi registrado neste dispositivo ou em outro.", 409)
    user = CollaborationUser(
        id=user_id,
        name=_text(payload.get("name"), 120, "name", True),
        avatar_url=_avatar_url(payload.get("avatarUrl")),
    )
    db.session.add(user)
    token = issue_access_token(user)
    db.session.commit()
    return jsonify({"user": {"id": user.id, "name": user.name, "avatarUrl": user.avatar_url}, "accessToken": token}), 201


@blueprint.get("/me")
@authenticated
def me():
    avatar = db.session.get(ProfileAvatar, g.current_user.id)
    db.session.commit()
    return jsonify({"id": g.current_user.id, "name": g.current_user.name,
                    "avatarUrl": avatar.data_url if avatar else g.current_user.avatar_url,
                    "avatarSet": avatar is not None}), 200


@blueprint.patch("/me/avatar")
@limiter.limit("30 per minute")
@authenticated
def update_profile_avatar():
    from ..services.profile_avatar import normalize_avatar
    from datetime import datetime, timezone
    payload = _json()
    if "avatarUrl" not in payload:
        raise ApiError("foto_invalida", "Informe a foto ou null para removê-la.", 400)
    value = normalize_avatar(payload["avatarUrl"])
    avatar = db.session.get(ProfileAvatar, g.current_user.id)
    if avatar is None:
        avatar = ProfileAvatar(user_id=g.current_user.id)
        db.session.add(avatar)
    avatar.data_url = value
    avatar.updated_at = datetime.now(timezone.utc)
    db.session.commit()
    return jsonify({"avatarUrl": value, "avatarSet": True}), 200


@blueprint.post("/identity/claim")
@authenticated
def claim_legacy_identity():
    if g.get("auth_provider") != "supabase":
        raise ApiError("login_externo_necessario", "Entre com sua conta antes de migrar a identidade local.", 403)
    payload = _json()
    legacy_token_value = _text(payload.get("legacyToken"), 500, "legacyToken", True)
    legacy_token = UserAccessToken.query.filter_by(token_hash=token_digest(legacy_token_value), revoked_at=None).first()
    if legacy_token is None:
        raise ApiError("token_legado_invalido", "A identidade local anterior não pôde ser confirmada.", 400)
    old_user = db.session.get(CollaborationUser, legacy_token.user_id)
    new_user = g.current_user
    if old_user is None or old_user.id == new_user.id:
        return jsonify({"user": {"id": new_user.id, "name": new_user.name, "avatarUrl": new_user.avatar_url}, "migrated": False}), 200

    for event in Event.query.filter_by(leader_id=old_user.id).all():
        event.leader_id = new_user.id
    for event in Event.query.filter_by(creator_id=old_user.id).all():
        event.creator_id = new_user.id
    for member in EventMember.query.filter_by(user_id=old_user.id).all():
        duplicate = EventMember.query.filter_by(event_id=member.event_id, user_id=new_user.id).first()
        if duplicate:
            db.session.delete(member)
        else:
            member.user_id = new_user.id
            member.name = new_user.name
            member.avatar_url = new_user.avatar_url
    for override in PersonalRepertoireOverride.query.filter_by(user_id=old_user.id).all():
        duplicate = PersonalRepertoireOverride.query.filter_by(repertoire_item_id=override.repertoire_item_id, user_id=new_user.id).first()
        if duplicate:
            db.session.delete(override)
        else:
            override.user_id = new_user.id
    for change in EventChange.query.filter_by(actor_id=old_user.id).all():
        change.actor_id = new_user.id
        change.actor_name = new_user.name
    for invitation in EventInvitation.query.filter_by(accepted_by=old_user.id).all():
        invitation.accepted_by = new_user.id
    for band in Band.query.filter_by(owner_id=old_user.id).all():
        band.owner_id = new_user.id
    for member in BandMember.query.filter_by(user_id=old_user.id).all():
        duplicate = BandMember.query.filter_by(band_id=member.band_id, user_id=new_user.id).first()
        if duplicate:
            if member.access_role == "owner":
                duplicate.access_role = "owner"
            db.session.delete(member)
        else:
            member.user_id = new_user.id
    UserAccessToken.query.filter_by(user_id=old_user.id).delete(synchronize_session=False)
    db.session.flush()
    db.session.delete(old_user)
    db.session.commit()
    return jsonify({"user": {"id": new_user.id, "name": new_user.name, "avatarUrl": new_user.avatar_url}, "migrated": True}), 200


@blueprint.get("/events")
@authenticated
def list_events():
    events = Event.query.join(EventMember, EventMember.event_id == Event.id).filter(EventMember.user_id == g.current_user.id).order_by(Event.updated_at.desc()).all()
    from ..models import EventPhoto
    # Batch the photos for the member's events instead of adding one query per event.
    g.event_photo_cache = {photo.event_id: photo for photo in EventPhoto.query.filter(EventPhoto.event_id.in_([event.id for event in events])).all()} if events else {}
    result = [_serialize_event(event, g.current_user.id) for event in events]
    db.session.commit()
    return jsonify({"events": result}), 200


@blueprint.post("/events")
@authenticated
def create_event():
    payload = _json()
    event_id = _identifier(payload.get("id"), "id", f"event_{uuid.uuid4().hex}")
    if db.session.get(Event, event_id) is not None:
        raise ApiError("evento_existente", "Este evento já existe no banco compartilhado.", 409)
    members, requested_leader = _members_payload(payload, g.current_user)
    band_id = _band_id_payload(payload, members)
    if requested_leader != g.current_user.id:
        raise ApiError("lider_inicial_invalido", "O criador deve ser o líder inicial do evento.", 403)
    location_data = _location_payload(payload)
    event = Event(
        id=event_id,
        title=_text(payload.get("title"), 160, "title", True),
        event_date=_text(payload.get("date"), 10, "date"),
        event_time=_text(payload.get("time"), 5, "time"),
        location=_text(payload.get("location"), 240, "location"),
        description=_text(payload.get("description"), 10000, "description"),
        band_id=band_id,
        leader_id=g.current_user.id,
        creator_id=g.current_user.id,
        created_at=_datetime(payload.get("createdAt"), datetime.now(timezone.utc)),
        updated_at=_datetime(payload.get("updatedAt"), datetime.now(timezone.utc)),
    )
    _assign_location(event, location_data)
    db.session.add(event)
    db.session.flush()
    _replace_members(event, members)
    _replace_repertoire(event, _repertoire_payload(payload))
    _adapt_vocal_keys(event)
    if not _restore_legacy_changes(event, payload):
        _change(event, "event.created", "criou o evento e o repertório")
    db.session.commit()
    return jsonify(_serialize_event(event, g.current_user.id)), 201


@blueprint.get("/events/<event_id>")
@authenticated
def get_event(event_id: str):
    event = _event_or_404(event_id)
    _member(event, g.current_user.id)
    result = _serialize_event(event, g.current_user.id)
    db.session.commit()
    return jsonify(result), 200


@blueprint.get("/events/<event_id>/version")
@authenticated
def get_event_version(event_id: str):
    """Resposta leve para o app saber se o evento aberto mudou.

    Lê só a versão do evento, sem carregar repertório, mensagens ou histórico,
    para o celular não baixar o evento inteiro quando nada mudou.
    """
    version = db.session.query(Event.version).filter(Event.id == str(event_id)).scalar()
    if version is None:
        raise ApiError("evento_nao_encontrado", "O evento não foi encontrado.", 404)
    if EventMember.query.filter_by(event_id=str(event_id), user_id=g.current_user.id).first() is None:
        raise ApiError("acesso_negado", "Somente integrantes podem acessar este evento.", 403)
    db.session.commit()
    return jsonify({"id": str(event_id), "remoteVersion": int(version)}), 200


@blueprint.get("/events/<event_id>/messages")
@authenticated
def list_event_messages(event_id: str):
    event = _event_or_404(event_id)
    _member(event, g.current_user.id)
    try:
        limit = max(1, min(int(request.args.get("limit", 100)), 200))
    except (TypeError, ValueError):
        limit = 100
    # Filtrar antes do limite para avisos antigos não ocuparem a página de mensagens.
    query = EventMessage.query.filter_by(event_id=event.id).filter(EventMessage.message_type != "system")
    before = request.args.get("before", "").strip()
    if before:
        query = query.filter(EventMessage.created_at < _datetime(before, datetime.now(timezone.utc)))
    values = list(reversed(query.order_by(EventMessage.created_at.desc()).limit(limit).all()))
    return jsonify({"messages": [_serialize_message(value) for value in values]}), 200


@blueprint.post("/events/<event_id>/messages")
@authenticated
def create_event_message(event_id: str):
    event = _event_or_404(event_id)
    _member(event, g.current_user.id)
    payload = _json()
    message_id = _text(payload.get("clientId"), 80, "clientId") or str(uuid.uuid4())
    message_type = _text(payload.get("type"), 16, "type") or "text"
    existing = db.session.get(EventMessage, message_id)
    if existing is not None:
        if existing.event_id != event.id or existing.sender_id != g.current_user.id:
            raise ApiError("mensagem_existente", "Este identificador de mensagem já está em uso.", 409)
        if (existing.message_type == "system") != (message_type == "system"):
            raise ApiError("mensagem_existente", "Este identificador de mensagem já está em uso.", 409)
        if message_type != "system":
            return jsonify(_serialize_message(existing)), 200
    if message_type == "system":
        # Clientes antigos esperam um objeto de mensagem (id/type), não HTTP 204:
        # sem ele não retiram o aviso da fila e bloqueiam as conversas seguintes.
        # A confirmação abaixo é efêmera: NÃO cria linha, recibo ou notificação.
        return jsonify({
            "id": message_id, "eventId": event.id, "type": "system",
            "ignored": True, "reason": "notifications_are_not_chat_messages",
            "content": "", "deleted": True, "reactions": {},
            "sender": {"id": g.current_user.id, "name": g.current_user.name, "avatarUrl": None},
            "createdAt": datetime.now(timezone.utc).isoformat(), "editedAt": None,
            "replyTo": None, "poll": None, "song": None, "attachment": None, "audio": None,
        }), 200
    if message_type not in {"text", "poll", "song", "playlist", "event", "image", "file"}:
        raise ApiError("tipo_invalido", "Tipo de mensagem inválido.", 400)
    content = _text(payload.get("content"), 5000 if message_type == "text" else 500, "content")
    poll = None
    if message_type == "poll":
        raw_poll = payload.get("poll") if isinstance(payload.get("poll"), dict) else {}
        question = _text(raw_poll.get("question"), 500, "poll.question", True)
        raw_options = raw_poll.get("options") if isinstance(raw_poll.get("options"), list) else []
        options = []
        for raw in raw_options[:10]:
            if not isinstance(raw, dict):
                continue
            label = _text(raw.get("label"), 240, "poll.options.label")
            if label:
                options.append({"id": _text(raw.get("id"), 80, "poll.options.id") or str(uuid.uuid4()), "label": label})
        if len(options) < 2:
            raise ApiError("enquete_invalida", "A enquete precisa de pelo menos duas opções.", 400)
        poll = {"question": question, "options": options, "multiple": bool(raw_poll.get("multiple")), "showVoters": raw_poll.get("showVoters") is not False, "votes": {}}
    elif message_type == "song":
        raw_song = payload.get("song") if isinstance(payload.get("song"), dict) else {}
        title = _text(raw_song.get("title"), 240, "song.title", True)
        artist = _text(raw_song.get("artist"), 240, "song.artist")
        raw_blocks = raw_song.get("blocos") if isinstance(raw_song.get("blocos"), list) else []
        blocks = []
        for raw in raw_blocks[:160]:
            if not isinstance(raw, dict):
                continue
            blocks.append({
                "l": _text(raw.get("l"), 1200, "song.blocos.l"),
                "c": _text(raw.get("c"), 1200, "song.blocos.c"),
            })
        poll = {
            "id": _text(raw_song.get("id"), 120, "song.id") or None,
            "title": title,
            "artist": artist,
            "album": _text(raw_song.get("album"), 240, "song.album") or None,
            "key": _text(raw_song.get("key"), 24, "song.key"),
            "capo": _text(raw_song.get("capo"), 24, "song.capo"),
            "artworkUrl": _text(raw_song.get("artworkUrl"), 2000, "song.artworkUrl") or None,
            "artworkSource": _text(raw_song.get("artworkSource"), 40, "song.artworkSource") or None,
            "youtubeThumbnailUrl": _text(raw_song.get("youtubeThumbnailUrl"), 2000, "song.youtubeThumbnailUrl") or None,
            "coverUrl": _text(raw_song.get("coverUrl"), 2000, "song.coverUrl") or None,
            "youtubeVideoId": _text(raw_song.get("youtubeVideoId"), 80, "song.youtubeVideoId") or None,
            "youtubeUrl": _text(raw_song.get("youtubeUrl"), 2000, "song.youtubeUrl") or None,
            "blocos": blocks,
        }
        content = title
    elif message_type in {"playlist", "event", "image", "file"}:
        raw_attachment = payload.get("attachment") if isinstance(payload.get("attachment"), dict) else {}
        title = _text(raw_attachment.get("title"), 240, "attachment.title", True)
        image_url = _text(raw_attachment.get("imageUrl"), 1_500_000, "attachment.imageUrl") or None
        if message_type == "image" and image_url and not image_url.startswith(("data:image/", "https://", "http://")):
            raise ApiError("anexo_invalido", "Imagem do anexo inválida.", 400)
        file_url = _text(raw_attachment.get("url"), 1_500_000, "attachment.url") or None
        if message_type == "file" and (not file_url or not file_url.startswith("data:")):
            raise ApiError("anexo_invalido", "Arquivo do anexo inválido.", 400)
        poll = {
            "id": _text(raw_attachment.get("id"), 120, "attachment.id") or None,
            "title": title,
            "subtitle": _text(raw_attachment.get("subtitle"), 240, "attachment.subtitle"),
            "imageUrl": image_url,
            "url": file_url if message_type == "file" else _text(raw_attachment.get("url"), 2000, "attachment.url") or None,
            "count": _text(raw_attachment.get("count"), 80, "attachment.count") or None,
            "fileName": _text(raw_attachment.get("fileName"), 240, "attachment.fileName") or None,
            "mimeType": _text(raw_attachment.get("mimeType"), 120, "attachment.mimeType") or None,
        }
        content = title
    elif not content:
        raise ApiError("mensagem_vazia", "Digite uma mensagem.", 400)
    message = EventMessage(
        id=message_id, event_id=event.id, sender_id=g.current_user.id,
        sender_name=g.current_user.name, sender_avatar_url=g.current_user.avatar_url,
        message_type=message_type, content=content, reply_to=_text(payload.get("replyTo"), 80, "replyTo") or None,
        poll=poll, reactions={},
    )
    db.session.add(message)
    db.session.commit()
    return jsonify(_serialize_message(message)), 201


@blueprint.patch("/events/<event_id>/messages/<message_id>")
@authenticated
def update_event_message(event_id: str, message_id: str):
    event = _event_or_404(event_id)
    _member(event, g.current_user.id)
    message = db.session.get(EventMessage, message_id)
    if message is None or message.event_id != event.id or message.message_type == "system":
        raise ApiError("mensagem_nao_encontrada", "Mensagem não encontrada.", 404)
    payload = _json()
    action = _text(payload.get("action"), 20, "action", True)
    now = datetime.now(timezone.utc)
    if action in {"edit", "delete"}:
        if message.sender_id != g.current_user.id:
            raise ApiError("mensagem_de_outro_usuario", "Você só pode alterar suas mensagens.", 403)
        if action == "edit":
            if message.message_type != "text":
                raise ApiError("edicao_invalida", "Somente mensagens de texto podem ser editadas.", 400)
            message.content = _text(payload.get("content"), 5000, "content", True)
        else:
            message.deleted, message.content = True, ""
            if message.message_type == "audio":
                from ..models import EventAudio
                audio = db.session.get(EventAudio, message.id)
                if audio:
                    db.session.delete(audio)
        message.edited_at = now
    elif action == "react":
        emoji = _text(payload.get("emoji"), 16, "emoji", True)
        if emoji not in {"👍", "❤️", "🙏"}:
            raise ApiError("reacao_invalida", "Reação inválida.", 400)
        reactions = dict(message.reactions or {})
        users = set(str(value) for value in reactions.get(emoji, []))
        if g.current_user.id in users:
            users.remove(g.current_user.id)
        else:
            users.add(g.current_user.id)
        reactions[emoji] = sorted(users)
        message.reactions = reactions
    elif action == "vote":
        if message.message_type != "poll" or not isinstance(message.poll, dict):
            raise ApiError("voto_invalido", "Esta mensagem não é uma enquete.", 400)
        option_id = _text(payload.get("optionId"), 80, "optionId", True)
        poll = dict(message.poll)
        if option_id not in {str(item.get("id")) for item in poll.get("options", [])}:
            raise ApiError("opcao_invalida", "Opção de enquete inválida.", 400)
        votes = {str(key): list(value or []) for key, value in dict(poll.get("votes") or {}).items()}
        if not poll.get("multiple"):
            votes = {key: [user for user in users if user != g.current_user.id] for key, users in votes.items()}
        selected = set(str(value) for value in votes.get(option_id, []))
        if g.current_user.id in selected:
            selected.remove(g.current_user.id)
        else:
            selected.add(g.current_user.id)
        votes[option_id] = sorted(selected)
        poll["votes"] = votes
        message.poll = poll
    else:
        raise ApiError("acao_invalida", "Ação de mensagem inválida.", 400)
    db.session.commit()
    return jsonify(_serialize_message(message)), 200


@blueprint.put("/events/<event_id>")
@authenticated
def update_event(event_id: str):
    event = _event_or_404(event_id)
    _leader(event, g.current_user.id)
    payload = _json()
    from ..services.vocal_key_history import vocalist_ids, refresh_history
    _expected_version(payload, event.version)
    previous_vocalists = vocalist_ids(event)
    refresh_history(previous_vocalists)
    previous_items = {item.id: item.song_id for item in sorted(event.repertoire, key=lambda item: item.position)}
    members, leader_id = _members_payload(payload, g.current_user, drop_unregistered=True)
    if leader_id != event.leader_id:
        raise ApiError("transferencia_exclusiva", "Use a opção de transferência de liderança para trocar o líder.", 403)
    band_id = _band_id_payload(payload, members)
    event.title = _text(payload.get("title"), 160, "title", True)
    event.event_date = _text(payload.get("date"), 10, "date")
    event.event_time = _text(payload.get("time"), 5, "time")
    event.location = _text(payload.get("location"), 240, "location")
    _assign_location(event, _location_payload(payload))
    event.description = _text(payload.get("description"), 10000, "description")
    event.band_id = band_id
    event.leader_id = leader_id
    details_changed = any(attr.history.has_changes() for attr in inspect(event).attrs)
    previous_members = {member.user_id: (member.name, member.role) for member in event.members}
    members_changed = previous_members != {member["id"]: (member["name"], member["role"]) for member in members}
    repertoire = _repertoire_payload(payload)
    surviving_items = {item["id"] for item in repertoire if previous_items.get(item["id"]) == item["songId"]}
    reordered = ([item for item in previous_items if item in surviving_items]
                 != [item["id"] for item in repertoire if item["id"] in surviving_items])
    event.version += 1
    event.updated_at = datetime.now(timezone.utc)
    _replace_members(event, members)
    _replace_repertoire(event, repertoire)
    current_vocalists = vocalist_ids(event)
    current_items = EventRepertoireItem.query.filter_by(event_id=event.id).all()
    added_items = {item.id for item in current_items if previous_items.get(item.id) != item.song_id}
    _adapt_vocal_keys(event, None if current_vocalists != previous_vocalists else added_items)
    if details_changed or members_changed:
        _change(event, "event.updated", "atualizou as informações do evento e a ordem do repertório"
                if reordered else "atualizou as informações do evento")
    elif reordered:
        _change(event, "repertoire.order.updated", "reordenou o repertório oficial")
    db.session.commit()
    return jsonify(_serialize_event(event, g.current_user.id)), 200


@blueprint.patch("/events/<event_id>/leader")
@authenticated
def transfer_event_leadership(event_id: str):
    event = _event_or_404(event_id)
    _leader(event, g.current_user.id)
    payload = _json()
    _expected_version(payload, event.version)
    next_leader_id = _identifier(payload.get("leaderId"), "leaderId")
    if next_leader_id == event.leader_id:
        raise ApiError("lider_inalterado", "Este integrante já é o líder do evento.", 400)
    next_leader = EventMember.query.filter_by(event_id=event.id, user_id=next_leader_id).first()
    if next_leader is None:
        raise ApiError("lider_invalido", "O novo líder precisa ser integrante do evento.", 400)
    event.leader_id = next_leader_id
    event.version += 1
    event.updated_at = datetime.now(timezone.utc)
    _change(event, "event.leader.transferred", f"transferiu a liderança para {next_leader.name}")
    db.session.commit()
    return jsonify(_serialize_event(event, g.current_user.id)), 200


def _account_required():
    if g.auth_provider != "supabase":
        raise ApiError("login_necessario", "Entre com sua conta para acessar os convites.", 403)


def _directory_name(name):
    # Legacy profiles can use an email as their display name. Never expose it.
    return name if "@" not in name else "Usuário Roudy"


def _public_profile(user):
    avatar = user.avatar_url if str(user.avatar_url or "").startswith("https://") else None
    handle = db.session.get(UserHandle, user.id)
    return {"id": user.id, "name": _directory_name(user.name), "avatarUrl": avatar, "username": handle.username if handle else None}


HANDLE_PATTERN = re.compile(r"^[a-z0-9_]{3,24}$")
RESERVED_HANDLES = {"admin", "administrator", "administrador", "roudy", "suporte", "support", "moderador", "root", "system"}


def _username(value):
    username = str(value or "").strip().lower()
    if not HANDLE_PATTERN.fullmatch(username) or username in RESERVED_HANDLES:
        raise ApiError("nome_usuario_invalido", "Use de 3 a 24 letras sem acento, números ou _. Este nome pode estar reservado.", 400)
    return username


@blueprint.get("/me/username")
@authenticated
def get_username():
    _account_required()
    handle = db.session.get(UserHandle, g.current_user.id)
    db.session.commit()
    return jsonify({"username": handle.username if handle else None})


@blueprint.get("/usernames/availability")
@authenticated
@limiter.limit("60 per minute", key_func=lambda: g.current_user.id)
def username_availability():
    _account_required()
    username = _username(request.args.get("username"))
    available = UserHandle.query.filter_by(username=username).first() is None
    db.session.commit()
    return jsonify({"username": username, "available": available})


@blueprint.post("/me/username")
@authenticated
@limiter.limit("20 per hour", key_func=lambda: g.current_user.id)
def claim_username():
    _account_required()
    username = _username(_json().get("username"))
    existing = db.session.get(UserHandle, g.current_user.id)
    if existing:
        if existing.username != username:
            raise ApiError("nome_usuario_fixo", "Seu nome de usuário já foi definido e não pode ser alterado.", 409)
        db.session.commit()
        return jsonify({"username": existing.username}), 200
    db.session.add(UserHandle(user_id=g.current_user.id, username=username))
    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        # Both uniqueness constraints are authoritative, even for concurrent requests.
        existing = db.session.get(UserHandle, g.current_user.id)
        if existing and existing.username == username:
            return jsonify({"username": username}), 200
        code = "nome_usuario_fixo" if existing else "nome_usuario_ocupado"
        raise ApiError(code, "O nome já foi definido nesta conta." if existing else "Este nome de usuário não está disponível.", 409) from None
    return jsonify({"username": username}), 201


def _utc(value):
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


@blueprint.get("/directory/users")
@authenticated
@limiter.limit("60 per minute", key_func=lambda: g.current_user.id)
def search_registered_users():
    _account_required()
    query = _text(request.args.get("q"), 120, "q")
    try:
        offset = int(request.args.get("offset", 0))
    except ValueError:
        raise ApiError("entrada_invalida", "Página inválida.", 400) from None
    if not 0 <= offset <= 10000:
        raise ApiError("entrada_invalida", "Página inválida.", 400)
    if len(query.lstrip('@')) < 2:
        return jsonify({"users": [], "nextOffset": None})
    from ..services.profile_instruments import normalize_instrument
    preferred = normalize_instrument(_text(request.args.get("role"), 80, "role"))
    # Ordena no banco ANTES de paginar; não filtra quem não toca o instrumento.
    ordering = []
    if preferred:
        matches = db.session.query(ProfileInstrument.user_id).filter(
            ProfileInstrument.user_id == CollaborationUser.id,
            ProfileInstrument.instrument == preferred,
        ).exists()
        ordering.append(case((matches, 0), else_=1))
    # Carrega foto e @ da página juntos, sem consultas extras para cada pessoa.
    rows = (db.session.query(
        CollaborationUser.id, CollaborationUser.name, CollaborationUser.avatar_url,
        UserHandle.username, ProfileAvatar.data_url,
        ProfileAvatar.user_id.is_not(None).label("avatar_set"),
    ).outerjoin(UserHandle, UserHandle.user_id == CollaborationUser.id)
    .outerjoin(ProfileAvatar, ProfileAvatar.user_id == CollaborationUser.id)
    .filter(
        CollaborationUser.id.in_(db.session.query(ExternalIdentity.user_id).filter_by(provider="supabase")),
        CollaborationUser.id != g.current_user.id,
        ~CollaborationUser.name.contains("@"),
        or_(CollaborationUser.name.ilike("%" + query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%", escape="\\"),
            UserHandle.username.contains(query.lstrip('@').lower(), autoescape=True)),
    ).order_by(*ordering, CollaborationUser.name, CollaborationUser.id).offset(offset).limit(21).all())
    users = [
        {"id": row.id, "name": _directory_name(row.name), "username": row.username,
         # Uma linha com foto nula é remoção explícita, não ausência de personalização.
         "avatarUrl": row.data_url if row.avatar_set else _avatar_url(row.avatar_url)}
        for row in rows[:20]
    ]
    db.session.commit()
    response = jsonify({"users": users, "nextOffset": offset + 20 if len(rows) > 20 else None})
    response.headers["Cache-Control"] = "private, no-store"
    return response


def _direct_invitation_json(invitation, event):
    sender = db.session.get(CollaborationUser, invitation.created_by)
    band = db.session.get(Band, event.band_id) if event.band_id else None
    return {"id": invitation.id, "eventId": event.id, "eventTitle": event.title,
            "eventDate": event.event_date, "role": invitation.musical_role,
            "bandName": band.name if band else None,
            "inviter": _public_profile(sender) if sender else {"name": "Líder"},
            "expiresAt": _iso(invitation.expires_at)}


@blueprint.post("/events/<event_id>/direct-invitations")
@authenticated
@limiter.limit("20 per hour", key_func=lambda: g.current_user.id)
def create_direct_invitation(event_id):
    _account_required()
    event = Event.query.filter_by(id=event_id).with_for_update().first()
    if event is None:
        raise ApiError("evento_nao_encontrado", "Evento não encontrado.", 404)
    _leader(event, g.current_user.id)
    payload = _json()
    target_id = _identifier(payload.get("userId"), "userId")
    target = db.session.get(CollaborationUser, target_id)
    if target is None or not ExternalIdentity.query.filter_by(provider="supabase", user_id=target_id).first():
        raise ApiError("usuario_invalido", "Usuário não encontrado.", 404)
    if target_id == g.current_user.id or EventMember.query.filter_by(event_id=event.id, user_id=target_id).first():
        raise ApiError("ja_integrante", "Essa pessoa já participa do evento.", 409)
    role = _text(payload.get("role"), 80, "role") or "Outra"
    if role.casefold() in {"líder", "lider", "liderança", "lideranca"}:
        raise ApiError("funcao_invalida", "O convite não transfere liderança.", 400)
    now = datetime.now(timezone.utc)
    invitation = DirectEventInvitation.query.filter_by(event_id=event.id, recipient_id=target_id).with_for_update().first()
    if invitation and invitation.status == "pending" and _utc(invitation.expires_at) > now and invitation.created_by == event.leader_id:
        raise ApiError("convite_pendente", "Já existe um convite pendente para essa pessoa.", 409)
    if invitation is None:
        invitation = DirectEventInvitation(id=str(uuid.uuid4()), event_id=event.id, recipient_id=target_id)
        db.session.add(invitation)
    # A new id prevents an old notification from answering a reissued invitation.
    invitation.id = str(uuid.uuid4())
    invitation.created_by = g.current_user.id
    invitation.musical_role = role
    invitation.status = "pending"
    invitation.created_at = now
    invitation.expires_at = now + timedelta(days=7)
    invitation.responded_at = None
    db.session.commit()
    from ..services.push_notifications import queue_invitation
    queue_invitation(event, target_id, role)
    return jsonify(_direct_invitation_json(invitation, event)), 201


@blueprint.get("/events/<event_id>/direct-invitations")
@authenticated
@limiter.limit("60 per minute", key_func=lambda: g.current_user.id)
def list_event_pending_invitations(event_id):
    """Convites enviados pelo líder que ainda aguardam resposta (Thiago, 07/12/2026: o líder não via
    quem já tinha sido convidado). Só leitura e só para o líder; nome e função, nada além do perfil público."""
    _account_required()
    event = _event_or_404(event_id)
    _leader(event, g.current_user.id)
    rows = (db.session.query(DirectEventInvitation, CollaborationUser)
            .join(CollaborationUser, CollaborationUser.id == DirectEventInvitation.recipient_id)
            .filter(DirectEventInvitation.event_id == event.id,
                    DirectEventInvitation.status == "pending",
                    DirectEventInvitation.expires_at > datetime.now(timezone.utc),
                    DirectEventInvitation.created_by == event.leader_id)
            .order_by(DirectEventInvitation.created_at.asc()).all())
    pending = []
    for invitation, user in rows:
        profile = _public_profile(user)
        pending.append({"id": invitation.id, "userId": user.id, "name": profile["name"], "avatarUrl": profile["avatarUrl"],
                        "role": invitation.musical_role, "expiresAt": _iso(invitation.expires_at)})
    return jsonify({"invitations": pending})


@blueprint.delete("/events/<event_id>/direct-invitations/<invitation_id>")
@authenticated
@limiter.limit("30 per minute", key_func=lambda: g.current_user.id)
def cancel_direct_invitation(event_id, invitation_id):
    """Thiago, 15/12/2026: o líder convidou pessoas erradas e não tinha como desfazer.
    Só o líder cancela; o convite fica marcado como cancelado (não é apagado)."""
    _account_required()
    event = Event.query.filter_by(id=event_id).with_for_update().first()
    if event is None:
        raise ApiError("evento_nao_encontrado", "Evento não encontrado.", 404)
    _leader(event, g.current_user.id)
    invitation = (DirectEventInvitation.query.filter_by(id=invitation_id, event_id=event.id)
                  .populate_existing().with_for_update().first())
    if invitation is None:
        raise ApiError("convite_invalido", "Convite não encontrado.", 404)
    if invitation.status == "cancelled":
        return jsonify({"status": "cancelled"})
    if invitation.status != "pending":
        raise ApiError("convite_respondido", "Essa pessoa já respondeu o convite.", 409)
    invitation.status = "cancelled"
    invitation.responded_at = datetime.now(timezone.utc)
    db.session.commit()
    return jsonify({"status": "cancelled"})


@blueprint.get("/direct-invitations")
@authenticated
@limiter.limit("60 per minute", key_func=lambda: g.current_user.id)
def list_direct_invitations():
    _account_required()
    rows = (db.session.query(DirectEventInvitation, Event).join(Event, Event.id == DirectEventInvitation.event_id)
            .filter(DirectEventInvitation.recipient_id == g.current_user.id,
                    DirectEventInvitation.status == "pending",
                    DirectEventInvitation.expires_at > datetime.now(timezone.utc),
                    DirectEventInvitation.created_by == Event.leader_id)
            .order_by(DirectEventInvitation.created_at.desc()).all())
    result = [_direct_invitation_json(invitation, event) for invitation, event in rows]
    db.session.commit()
    return jsonify({"invitations": result})


@blueprint.post("/direct-invitations/<invitation_id>/respond")
@authenticated
def respond_direct_invitation(invitation_id):
    _account_required()
    action = _json().get("action")
    if action not in {"accept", "reject"}:
        raise ApiError("entrada_invalida", "Escolha aceitar ou rejeitar.", 400)
    # Lock event before invitation, in the same order as invitation creation.
    initial = DirectEventInvitation.query.filter_by(id=invitation_id, recipient_id=g.current_user.id).first()
    if initial is None:
        raise ApiError("convite_invalido", "Convite não encontrado.", 404)
    event = Event.query.filter_by(id=initial.event_id).with_for_update().first()
    invitation = DirectEventInvitation.query.filter_by(id=invitation_id, recipient_id=g.current_user.id).populate_existing().with_for_update().first()
    if invitation is None or event is None:
        raise ApiError("convite_invalido", "Convite não encontrado.", 404)
    if invitation.status != "pending":
        if invitation.status == "accepted" and action == "accept":
            _member(event, g.current_user.id)
            return jsonify({"event": _serialize_event(event, g.current_user.id)})
        if invitation.status == "rejected" and action == "reject":
            return jsonify({"status": "rejected"})
        if invitation.status == "cancelled":
            raise ApiError("convite_cancelado", "O líder cancelou este convite.", 410)
        raise ApiError("convite_respondido", "O convite já foi respondido.", 409)
    if _utc(invitation.expires_at) <= datetime.now(timezone.utc) or invitation.created_by != event.leader_id:
        raise ApiError("convite_expirado", "Convite expirado. Peça um novo convite ao líder.", 410)
    if action == "accept":
        if not EventMember.query.filter_by(event_id=event.id, user_id=g.current_user.id).first():
            member = EventMember(event_id=event.id, user_id=g.current_user.id, name=_public_profile(g.current_user)["name"],
                                 avatar_url=g.current_user.avatar_url, role=invitation.musical_role)
            db.session.add(member)
            _record_membership_notice_boundary(event, [member])
            event.version += 1
            event.updated_at = datetime.now(timezone.utc)
            _change(event, "event.member.joined", "aceitou o convite para participar")
            from ..services.vocal_key_history import is_vocalist
            if is_vocalist(invitation.musical_role):
                _adapt_vocal_keys(event)
        if event.band_id and not BandMember.query.filter_by(band_id=event.band_id, user_id=g.current_user.id).first():
            db.session.add(BandMember(band_id=event.band_id, user_id=g.current_user.id,
                                      access_role="member", musical_role=invitation.musical_role))
            band = db.session.get(Band, event.band_id)
            band.updated_at = datetime.now(timezone.utc)
        invitation.status = "accepted"
    else:
        invitation.status = "rejected"
    invitation.responded_at = datetime.now(timezone.utc)
    db.session.commit()
    return jsonify({"event": _serialize_event(event, g.current_user.id)} if action == "accept" else {"status": "rejected"})


@blueprint.post("/events/<event_id>/invitations")
@authenticated
def create_event_invitation(event_id: str):
    event = _event_or_404(event_id)
    _leader(event, g.current_user.id)
    if g.auth_provider != "supabase":
        raise ApiError("login_necessario", "Entre com sua conta para enviar convites.", 403)
    payload = _json()
    # Convite compartilhado não conhece o destinatário; use o nome da conta no aceite.
    name = _text(payload.get("name"), 120, "name")
    role = _text(payload.get("role"), 80, "role") or "Outra"
    if role.casefold() in {"líder", "lider", "liderança", "lideranca"}:
        raise ApiError("funcao_invalida", "A liderança é exclusiva do criador do evento.", 400)
    token = secrets.token_urlsafe(32)
    expires_at = datetime.now(timezone.utc) + timedelta(days=7)
    db.session.add(EventInvitation(
        id=str(uuid.uuid4()), event_id=event.id, token_hash=token_digest(token),
        invited_name=name, musical_role=role, created_by=g.current_user.id, expires_at=expires_at,
    ))
    db.session.commit()
    return jsonify({"token": token, "eventTitle": event.title, "name": name, "role": role, "expiresAt": _iso(expires_at)}), 201


@blueprint.post("/invitations/<token>/accept")
@authenticated
def accept_event_invitation(token: str):
    if g.auth_provider != "supabase":
        raise ApiError("login_necessario", "Entre com sua conta para aceitar o convite.", 403)
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", token):
        raise ApiError("convite_invalido", "O convite é inválido.", 400)
    invitation = EventInvitation.query.filter_by(token_hash=token_digest(token)).with_for_update().first()
    if invitation is None:
        raise ApiError("convite_invalido", "O convite não foi encontrado.", 404)
    if invitation.accepted_by and invitation.accepted_by != g.current_user.id:
        raise ApiError("convite_utilizado", "Este convite já foi usado.", 409)
    event = _event_or_404(invitation.event_id)
    if invitation.accepted_by == g.current_user.id:
        result = _serialize_event(event, g.current_user.id)
        db.session.commit()
        return jsonify(result), 200
    expiry = invitation.expires_at.replace(tzinfo=timezone.utc) if invitation.expires_at.tzinfo is None else invitation.expires_at
    if expiry < datetime.now(timezone.utc):
        raise ApiError("convite_expirado", "Este convite expirou. Peça um novo link ao líder.", 410)
    member = EventMember.query.filter_by(event_id=event.id, user_id=g.current_user.id).first()
    joined_now = member is None
    if joined_now:
        member = EventMember(event_id=event.id, user_id=g.current_user.id,
                             name=invitation.invited_name or g.current_user.name, role=invitation.musical_role,
                             avatar_url=g.current_user.avatar_url)
        db.session.add(member)
        _record_membership_notice_boundary(event, [member])
    if event.band_id:
        band_member = BandMember.query.filter_by(band_id=event.band_id, user_id=g.current_user.id).first()
        if band_member is None:
            db.session.add(BandMember(band_id=event.band_id, user_id=g.current_user.id,
                                      access_role="member", musical_role=invitation.musical_role))
            band = db.session.get(Band, event.band_id)
            band.updated_at = datetime.now(timezone.utc)
    invitation.accepted_by = g.current_user.id
    invitation.accepted_at = datetime.now(timezone.utc)
    event.version += 1
    event.updated_at = datetime.now(timezone.utc)
    _change(event, "event.member.joined", "entrou no evento pelo convite")
    from ..services.vocal_key_history import is_vocalist
    if joined_now and is_vocalist(invitation.musical_role):
        _adapt_vocal_keys(event)
    db.session.commit()
    return jsonify(_serialize_event(event, g.current_user.id)), 200


@blueprint.patch("/events/<event_id>/repertoire/<item_id>/shared")
@authenticated
def update_shared_item(event_id: str, item_id: str):
    event = _event_or_404(event_id)
    _leader(event, g.current_user.id)
    payload = _json()
    _expected_version(payload, event.version)
    item = db.session.get(EventRepertoireItem, item_id)
    if item is None or item.event_id != event.id:
        raise ApiError("item_nao_encontrado", "A música não pertence a este repertório.", 404)
    before = _repertoire_edit_snapshot(item)
    from ..services.vocal_key_history import mark_manual_edit, refresh_history, vocalist_ids
    refresh_history(vocalist_ids(event))
    next_key = _text(payload.get("key"), 32, "key")
    mark_manual_edit(item, next_key, _text(payload.get("chordSheet"), 100000, "chordSheet"), _text(payload.get("chordSheetKey"), 32, "chordSheetKey"))
    item.shared_key = next_key
    item.shared_title = _text(payload.get("title"), 160, "title")
    item.shared_artist = _text(payload.get("artist"), 160, "artist")
    item.shared_capo = _text(payload.get("capo"), 20, "capo")
    item.shared_chord_sheet = _text(payload.get("chordSheet"), 100000, "chordSheet")
    item.shared_notes = _text(payload.get("notes"), 10000, "notes")
    previous_song_data = item.shared_song_data
    if "songData" in payload:
        item.shared_song_data = _event_song_data(payload["songData"])
    event.version += 1
    event.updated_at = datetime.now(timezone.utc)
    _record_repertoire_edit(event, item, before, metadata_changed=previous_song_data != item.shared_song_data)
    db.session.flush()
    refresh_history(vocalist_ids(event))
    db.session.commit()
    return jsonify(_serialize_event(event, g.current_user.id)), 200


@blueprint.post("/events/<event_id>/repertoire/<item_id>/review")
@authenticated
def review_repertoire_item(event_id: str, item_id: str):
    event = _event_or_404(event_id)
    _member(event, g.current_user.id)
    item = db.session.get(EventRepertoireItem, item_id)
    if item is None or item.event_id != event.id:
        raise ApiError("item_nao_encontrado", "A música não pertence a este repertório.", 404)
    payload = _json()
    client_receipt_id = _identifier(payload.get("clientReceiptId"), "clientReceiptId")
    expected_revision = _text(payload.get("expectedRevision"), 64, "expectedRevision", True)
    reviewed_at = _datetime(payload.get("reviewedAt"), datetime.now(timezone.utc))
    if reviewed_at > datetime.now(timezone.utc) + timedelta(minutes=10):
        raise ApiError("data_invalida", "A confirmação possui uma data futura inválida.", 400)
    try:
        receipt, created = mark_reviewed(event, item, g.current_user.id, client_receipt_id, expected_revision, reviewed_at)
    except StaleRevision as error:
        raise ApiError("revisao_desatualizada", "A música mudou antes da sincronização. Revise a versão atual.", 409,
                       details={"currentRevision": error.current_revision}) from None
    except ReceiptConflict:
        raise ApiError("confirmacao_duplicada", "Esta confirmação já foi usada em outro contexto.", 409) from None
    db.session.commit()
    return jsonify({
        "receipt": serialize_receipt(receipt),
        "preparation": serialize_preparation(event, item, g.current_user.id),
        "created": created,
    }), 201 if created else 200


def _serialize_context_acknowledgement(value: ContextAcknowledgement) -> dict:
    return {
        "id": value.id, "userId": value.user_id, "eventId": value.event_id,
        "fingerprint": value.fingerprint, "actionType": value.action_type,
        "acknowledgedAt": value.acknowledged_at.isoformat(),
    }


@blueprint.get("/context-acknowledgements")
@authenticated
def list_context_acknowledgements():
    values = ContextAcknowledgement.query.filter_by(user_id=g.current_user.id).order_by(ContextAcknowledgement.acknowledged_at.desc()).all()
    return jsonify({"acknowledgements": [_serialize_context_acknowledgement(value) for value in values]}), 200


@blueprint.post("/context-acknowledgements")
@authenticated
def acknowledge_context_action():
    payload = _json()
    event_id = _identifier(payload.get("eventId"), "eventId")
    event = _event_or_404(event_id)
    _member(event, g.current_user.id)
    fingerprint = _text(payload.get("fingerprint"), 300, "fingerprint", True)
    action_type = _text(payload.get("actionType"), 80, "actionType", True)
    if action_type not in CONTEXT_ACTION_TYPES:
        raise ApiError("acao_invalida", "A ação contextual não é reconhecida.", 400)
    acknowledged_at = _datetime(payload.get("acknowledgedAt"), datetime.now(timezone.utc))
    if acknowledged_at > datetime.now(timezone.utc) + timedelta(minutes=10):
        raise ApiError("data_invalida", "O reconhecimento possui uma data futura inválida.", 400)
    existing = ContextAcknowledgement.query.filter_by(user_id=g.current_user.id, fingerprint=fingerprint).first()
    if existing is not None:
        if existing.event_id != event.id or existing.action_type != action_type:
            raise ApiError("reconhecimento_duplicado", "Esta identificação já foi usada em outro contexto.", 409)
        return jsonify({"acknowledgement": _serialize_context_acknowledgement(existing), "created": False}), 200
    value = ContextAcknowledgement(
        id=str(uuid.uuid4()), user_id=g.current_user.id, event_id=event.id,
        fingerprint=fingerprint, action_type=action_type, acknowledged_at=acknowledged_at,
    )
    db.session.add(value)
    db.session.commit()
    return jsonify({"acknowledgement": _serialize_context_acknowledgement(value), "created": True}), 201


@blueprint.put("/events/<event_id>/repertoire/<item_id>/personal")
@authenticated
def update_personal_item(event_id: str, item_id: str):
    event = _event_or_404(event_id)
    _member(event, g.current_user.id)
    item = db.session.get(EventRepertoireItem, item_id)
    if item is None or item.event_id != event.id:
        raise ApiError("item_nao_encontrado", "A música não pertence a este repertório.", 404)
    payload = _json()
    override = PersonalRepertoireOverride.query.filter_by(repertoire_item_id=item.id, user_id=g.current_user.id).first()
    if override is None:
        override = PersonalRepertoireOverride(event_id=event.id, repertoire_item_id=item.id, user_id=g.current_user.id)
        db.session.add(override)
    override.personal_title = _text(payload.get("title"), 160, "title")
    override.personal_artist = _text(payload.get("artist"), 160, "artist")
    override.personal_key = _text(payload.get("key"), 32, "key")
    override.personal_capo = _text(payload.get("capo"), 20, "capo")
    override.personal_chord_sheet = _text(payload.get("chordSheet"), 100000, "chordSheet")
    override.personal_notes = _text(payload.get("notes"), 10000, "notes")
    if "songData" in payload:
        override.personal_song_data = _event_song_data(payload["songData"])
    db.session.commit()
    return jsonify(_serialize_event(event, g.current_user.id)), 200


@blueprint.delete("/events/<event_id>/repertoire/<item_id>/personal")
@authenticated
def delete_personal_item(event_id: str, item_id: str):
    event = _event_or_404(event_id)
    _member(event, g.current_user.id)
    item = db.session.get(EventRepertoireItem, item_id)
    if item is None or item.event_id != event.id:
        raise ApiError("item_nao_encontrado", "A música não pertence a este repertório.", 404)
    override = PersonalRepertoireOverride.query.filter_by(event_id=event.id, repertoire_item_id=item_id, user_id=g.current_user.id).first()
    if override is not None:
        db.session.delete(override)
    db.session.commit()
    return jsonify(_serialize_event(event, g.current_user.id)), 200


@blueprint.delete("/events/<event_id>")
@authenticated
def delete_event(event_id: str):
    event = _event_or_404(event_id)
    _leader(event, g.current_user.id)
    from ..services.vocal_key_history import refresh_history, vocalist_ids
    refresh_history(vocalist_ids(event))
    db.session.delete(event)
    db.session.commit()
    return "", 204


@blueprint.delete("/events/<event_id>/members/me")
@authenticated
def leave_event(event_id: str):
    event = _event_or_404(event_id)
    member = _member(event, g.current_user.id)
    if event.leader_id == g.current_user.id:
        raise ApiError(
            "lider_nao_pode_sair",
            "Transfira a liderança antes de sair do evento.",
            403,
        )
    event.version += 1
    event.updated_at = datetime.now(timezone.utc)
    _change(event, "event.member.left", "saiu do evento")
    db.session.delete(member)
    db.session.commit()
    return "", 204


@blueprint.put("/events/<event_id>/photo")
@authenticated
def update_event_photo(event_id):
    import base64
    import binascii
    import io
    from PIL import Image, UnidentifiedImageError
    from ..models import EventPhoto
    event = _event_or_404(event_id)
    _member(event, g.current_user.id)
    payload = _json()
    _expected_version(payload, event.version)
    if "photoUrl" not in payload:
        raise ApiError("foto_invalida", "Informe a foto ou null para removê-la.", 400)
    value = payload.get("photoUrl")
    if value is not None:
        if not isinstance(value, str) or len(value) > 1_500_000:
            raise ApiError("foto_invalida", "Use uma foto de até 1 MB.", 400)
        match = re.fullmatch(r"data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)", value)
        if not match:
            raise ApiError("foto_invalida", "Use uma imagem JPEG, PNG ou WebP válida.", 400)
        try:
            content = base64.b64decode(match.group(2), validate=True)
            with Image.open(io.BytesIO(content)) as image:
                if image.format not in {"JPEG", "PNG", "WEBP"} or max(image.size) > 2048:
                    raise ValueError("image dimensions")
                image.verify()
        except (ValueError, binascii.Error, UnidentifiedImageError, OSError, Image.DecompressionBombError):
            raise ApiError("foto_invalida", "Não foi possível validar a imagem.", 400)
    photo = db.session.get(EventPhoto, event.id)
    if photo is None:
        photo = EventPhoto(event_id=event.id)
        db.session.add(photo)
    photo.data_url = value
    event.version += 1
    event.updated_at = datetime.now(timezone.utc)
    db.session.commit()
    return jsonify(_serialize_event(event, g.current_user.id))
