"""Notificações push (Web Push/VAPID) do ROUDY.

- A chave do servidor é criada uma vez e guardada no banco (tabela push_server_keys).
- O envio acontece em segundo plano, depois da resposta: nunca atrasa nem derruba a ação do usuário.
- Endereços que o celular descartou (404/410) são removidos.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import threading
import uuid
from datetime import datetime, timezone

from flask import current_app, g, has_request_context
from sqlalchemy.exc import IntegrityError

from ..database import db
from ..models import EventMember, PushServerKey, PushSubscription

log = logging.getLogger(__name__)

MAX_FAILURES = 5
# Tipos de mudança que viram notificação. Ficam de fora os automáticos/internos
# (criação, tom adaptado ao vocalista, ordem, metadados) para não virar spam.
PUSH_KINDS = {
    "repertoire.song.added": "adicionou uma música",
    "repertoire.song.removed": "removeu uma música",
    "repertoire.key.updated": "mudou o tom",
    "repertoire.structure.updated": "alterou a cifra",
    "repertoire.capo.updated": "alterou o capotraste",
    "repertoire.notes.updated": "alterou as anotações",
    "event.updated": "atualizou a escala",
    "event.leader.transferred": "passou a liderança",
    "event.member.joined": "entrou na escala",
}


def endpoint_hash(endpoint: str) -> str:
    return hashlib.sha256(endpoint.encode("utf-8")).hexdigest()


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def server_keys() -> PushServerKey:
    row = db.session.get(PushServerKey, 1)
    if row is not None:
        return row
    from cryptography.hazmat.primitives import serialization
    from py_vapid import Vapid02

    vapid = Vapid02()
    vapid.generate_keys()
    public = vapid.public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    row = PushServerKey(id=1, private_pem=vapid.private_pem().decode("ascii"), public_key=_b64url(public))
    db.session.add(row)
    try:
        db.session.commit()
    except IntegrityError:  # outro processo criou ao mesmo tempo: usa a dele
        db.session.rollback()
        row = db.session.get(PushServerKey, 1)
    return row


def save_subscription(user_id: str, endpoint: str, p256dh: str, auth: str) -> PushSubscription:
    digest = endpoint_hash(endpoint)
    row = PushSubscription.query.filter_by(endpoint_hash=digest).first()
    now = datetime.now(timezone.utc)
    if row is None:
        row = PushSubscription(id=str(uuid.uuid4()), endpoint_hash=digest, endpoint=endpoint, created_at=now)
        db.session.add(row)
    # Mesmo celular com outra conta: o aparelho passa a ser da conta atual.
    row.user_id, row.p256dh, row.auth, row.updated_at, row.failures = user_id, p256dh, auth, now, 0
    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        row = PushSubscription.query.filter_by(endpoint_hash=digest).first()
        row.user_id, row.p256dh, row.auth, row.updated_at, row.failures = user_id, p256dh, auth, now, 0
        db.session.commit()
    return row


def remove_subscription(user_id: str, endpoint: str) -> bool:
    row = PushSubscription.query.filter_by(endpoint_hash=endpoint_hash(endpoint), user_id=user_id).first()
    if row is None:
        return False
    db.session.delete(row)
    db.session.commit()
    return True


# ── fila da requisição ──────────────────────────────────────────────────────
def _queue() -> list:
    if not has_request_context():
        return []
    if "push_queue" not in g:
        g.push_queue = []
    return g.push_queue


def queue_event_change(event, kind: str, summary: str, affected_users=None) -> None:
    if kind not in PUSH_KINDS:
        return
    _queue().append({"type": "change", "eventId": event.id, "title": event.title or "Escala", "summary": summary,
                     "affected": list(affected_users or []), "actorId": g.current_user.id,
                     "actorName": g.current_user.name or "Alguém", "leaderId": event.leader_id, "kind": kind})


ROLE_LABELS = {"vocal": "vocalista", "vocalista": "vocalista", "backing vocal": "backing vocal", "guitarra": "guitarrista",
               "violão": "violonista", "violao": "violonista", "baixo": "baixista", "bateria": "baterista",
               "teclado": "tecladista", "ukulele": "ukulele", "violino": "violinista", "outra": ""}


def queue_invitation(event, recipient_id: str, role: str) -> None:
    key = str(role or "").strip().casefold()
    role_label = ROLE_LABELS.get(key, str(role or "").strip())
    _queue().append({"type": "invite", "eventId": event.id, "title": event.title or "uma escala",
                     "recipient": recipient_id, "actorName": g.current_user.name or "Alguém", "role": role_label})


def _messages_from_queue(queue: list) -> list[tuple[list[str], dict]]:
    """Agrupa por escala: várias mudanças num mesmo salvamento viram uma notificação só."""
    messages = []
    changes: dict[str, list] = {}
    for item in queue:
        if item["type"] == "invite":
            role = f" como {item['role']}" if item.get("role") else ""
            messages.append(([item["recipient"]], {
                "title": "Convite para escala",
                "body": f"{item['actorName']} te convidou para {item['title']}{role}.",
                "url": "./#convites", "tag": "convite-" + item["eventId"],
            }))
        else:
            changes.setdefault(item["eventId"], []).append(item)
    for event_id, items in changes.items():
        members = [row.user_id for row in EventMember.query.filter_by(event_id=event_id).all()]
        actor = items[-1]["actorId"]
        recipients = set()
        for item in items:
            targets = item["affected"] or members
            if item["kind"] == "event.member.joined":
                targets = [item["leaderId"]]  # só o líder precisa saber quem aceitou
            recipients.update(user for user in targets if user in members or user == item["leaderId"])
        recipients.discard(actor)
        if not recipients:
            continue
        first = items[0]
        body = f"{first['actorName']} {first['summary']}".replace("do evento", "da escala").replace("no evento", "na escala") if len(items) == 1 else f"{first['actorName']} fez {len(items)} alterações na escala."
        messages.append((sorted(recipients), {"title": first["title"], "body": body[:240],
                                              "url": "./?escala=" + event_id, "tag": "escala-" + event_id}))
    return messages


def flush_request_queue(response):
    """Chamado no fim da requisição: só envia se a ação deu certo."""
    queue = g.pop("push_queue", None) if has_request_context() else None
    if not queue or response.status_code >= 400 or current_app.config.get("PUSH_DISABLED"):
        return response
    try:
        messages = _messages_from_queue(queue)
        if not messages:
            return response
        jobs = []
        for users, payload in messages:
            for sub in PushSubscription.query.filter(PushSubscription.user_id.in_(users)).all():
                jobs.append((sub.id, sub.endpoint, sub.p256dh, sub.auth, payload))
        if not jobs:
            return response
        keys = server_keys()
        app = current_app._get_current_object()
        if app.config.get("PUSH_SEND_INLINE"):
            _send_all(app, keys.private_pem, jobs)
        else:
            threading.Thread(target=_send_all, args=(app, keys.private_pem, jobs), daemon=True).start()
    except Exception:  # notificação nunca pode quebrar a ação principal
        log.exception("push_queue_failed")
    return response


def _send_all(app, private_pem: str, jobs: list) -> None:
    from py_vapid import Vapid02
    from pywebpush import WebPushException, webpush

    sender = app.config.get("PUSH_SENDER") or webpush
    with app.app_context():
        vapid = Vapid02.from_pem(private_pem.encode("ascii"))
        subject = app.config.get("VAPID_SUBJECT") or "https://simplificandocifras.netlify.app"
        gone, failed, ok = [], [], []
        for sub_id, endpoint, p256dh, auth, payload in jobs:
            try:
                sender(subscription_info={"endpoint": endpoint, "keys": {"p256dh": p256dh, "auth": auth}},
                       data=json.dumps(payload, ensure_ascii=False), vapid_private_key=vapid,
                       vapid_claims={"sub": subject}, ttl=24 * 3600, timeout=10)
                ok.append(sub_id)
            except WebPushException as error:
                status = getattr(getattr(error, "response", None), "status_code", None)
                (gone if status in (404, 410) else failed).append(sub_id)
                log.warning("push_failed status=%s", status)
            except Exception:
                failed.append(sub_id)
                log.exception("push_failed")
        try:
            if gone:
                PushSubscription.query.filter(PushSubscription.id.in_(gone)).delete(synchronize_session=False)
            for row in PushSubscription.query.filter(PushSubscription.id.in_(failed)).all() if failed else []:
                row.failures = (row.failures or 0) + 1
                if row.failures >= MAX_FAILURES:
                    db.session.delete(row)
            if ok:
                PushSubscription.query.filter(PushSubscription.id.in_(ok), PushSubscription.failures > 0).update({"failures": 0}, synchronize_session=False)
            db.session.commit()
        except Exception:
            db.session.rollback()
            log.exception("push_cleanup_failed")
        finally:
            db.session.remove()
