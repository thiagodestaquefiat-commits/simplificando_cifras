# MANUTENÇÃO: Autenticação das rotas: token próprio legado ou identidade externa validada.
# MANUTENÇÃO: g.current_user é definido pelo servidor; nunca aceitar identidade sem validação do token.
from __future__ import annotations

import hashlib
import secrets
import threading
import uuid
from datetime import datetime, timedelta, timezone
from functools import wraps

from flask import current_app, g, request

from ..database import db
from ..errors import ApiError
from ..models import CollaborationUser, ExternalIdentity, UserAccessToken
from .supabase_auth import SupabaseAuthError

LAST_USED_WRITE_INTERVAL = timedelta(minutes=10)
# No primeiro acesso o app abre com vários pedidos ao mesmo tempo: só um deles cria a pessoa.
_first_access_lock = threading.Lock()


def _register_first_access(subject: str, name: str, avatar_url: str | None) -> CollaborationUser:
    with _first_access_lock:
        db.session.rollback()  # enxerga o que outro pedido acabou de gravar
        identity = ExternalIdentity.query.filter_by(provider="supabase", subject=subject).first()
        user = db.session.get(CollaborationUser, identity.user_id if identity else subject)
        if user is None:
            user = CollaborationUser(id=identity.user_id if identity else subject, name=name, avatar_url=avatar_url)
            db.session.add(user)
            db.session.flush()
        if identity is None:
            db.session.add(ExternalIdentity(provider="supabase", subject=subject, user_id=user.id))
        db.session.commit()
        return user


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def search_limit_key() -> str:
    """Limite de buscas por pessoa: atrás do Railway todo mundo chega com o mesmo endereço, e uma pessoa
    digitando gastava o limite das outras."""
    header = request.headers.get("Authorization", "").strip()
    return _digest(header) if header else (request.remote_addr or "127.0.0.1")


def token_digest(token: str) -> str:
    return _digest(token)


def issue_access_token(user: CollaborationUser) -> str:
    raw = secrets.token_urlsafe(current_app.config["COLLABORATION_TOKEN_BYTES"])
    db.session.add(UserAccessToken(id=str(uuid.uuid4()), user_id=user.id, token_hash=_digest(raw)))
    return raw


def authenticated(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        header = request.headers.get("Authorization", "")
        scheme, _, raw = header.partition(" ")
        if scheme.lower() != "bearer" or not raw.strip():
            raise ApiError("autenticacao_necessaria", "Informe o token pessoal para acessar os eventos.", 401)
        token = UserAccessToken.query.filter_by(token_hash=_digest(raw.strip()), revoked_at=None).first()
        if token is not None:
            user = db.session.get(CollaborationUser, token.user_id)
            if user is None:
                raise ApiError("usuario_invalido", "O usuário deste token não existe mais.", 401)
            now = datetime.now(timezone.utc)
            last_used = token.last_used_at
            if last_used is not None and last_used.tzinfo is None:
                last_used = last_used.replace(tzinfo=timezone.utc)
            # Grava o último uso no máximo a cada 10 minutos: com um evento aberto
            # o app consulta o servidor com frequência e cada gravação pesa no banco.
            if last_used is None or now - last_used >= LAST_USED_WRITE_INTERVAL:
                token.last_used_at = now
            g.current_access_token = token
            g.auth_provider = "local"
        else:
            provider = current_app.extensions.get("supabase_auth")
            try:
                external = provider.validate(raw.strip()) if provider else None
            except SupabaseAuthError as error:
                raise ApiError("token_invalido", str(error), 401) from error
            if not external:
                raise ApiError("token_invalido", "O token pessoal é inválido ou foi revogado.", 401)
            subject = str(external["id"])
            identity = ExternalIdentity.query.filter_by(provider="supabase", subject=subject).first()
            user_id = identity.user_id if identity else subject
            metadata = external.get("user_metadata") if isinstance(external.get("user_metadata"), dict) else {}
            name = str(metadata.get("full_name") or metadata.get("name") or external.get("email") or "Usuário").strip()[:120]
            avatar_url = str(metadata.get("avatar_url") or metadata.get("picture") or "").strip()[:500] or None
            user = db.session.get(CollaborationUser, user_id)
            if user is None or identity is None:
                user = _register_first_access(subject, name, avatar_url)
            user.name = name or user.name
            user.avatar_url = avatar_url or user.avatar_url
            g.current_access_token = None
            from .profile_instruments import sync_profile_instruments
            sync_profile_instruments(user.id, metadata)
            g.auth_provider = "supabase"
            g.external_subject = subject
        g.current_user = user
        return handler(*args, **kwargs)

    return wrapped
