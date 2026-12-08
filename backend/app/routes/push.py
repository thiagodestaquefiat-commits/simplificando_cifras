from flask import Blueprint, g, jsonify, request

from .. import limiter
from ..errors import ApiError
from ..services.collaboration_auth import authenticated
from ..services.push_notifications import remove_subscription, save_subscription, server_keys

blueprint = Blueprint("push", __name__, url_prefix="/api/collaboration/push")


def _account_required():
    if g.auth_provider != "supabase":
        raise ApiError("login_necessario", "Entre com sua conta para receber notificações.", 403)


def _subscription_payload():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise ApiError("inscricao_invalida", "Inscrição de notificação inválida.", 400)
    endpoint = body.get("endpoint")
    keys = body.get("keys") if isinstance(body.get("keys"), dict) else {}
    if not isinstance(endpoint, str) or not endpoint.startswith("https://") or len(endpoint) > 2000:
        raise ApiError("inscricao_invalida", "Endereço de notificação inválido.", 400)
    return endpoint, keys


@blueprint.get("/public-key")
@authenticated
@limiter.limit("30 per minute", key_func=lambda: g.current_user.id)
def public_key():
    _account_required()
    return jsonify({"publicKey": server_keys().public_key})


@blueprint.post("/subscriptions")
@authenticated
@limiter.limit("20 per minute", key_func=lambda: g.current_user.id)
def subscribe():
    _account_required()
    endpoint, keys = _subscription_payload()
    p256dh, auth = keys.get("p256dh"), keys.get("auth")
    if not isinstance(p256dh, str) or not isinstance(auth, str) or not 20 <= len(p256dh) <= 200 or not 8 <= len(auth) <= 100:
        raise ApiError("inscricao_invalida", "Chaves de notificação inválidas.", 400)
    save_subscription(g.current_user.id, endpoint, p256dh, auth)
    return jsonify({"subscribed": True})


@blueprint.delete("/subscriptions")
@authenticated
@limiter.limit("20 per minute", key_func=lambda: g.current_user.id)
def unsubscribe():
    _account_required()
    endpoint, _ = _subscription_payload()
    remove_subscription(g.current_user.id, endpoint)
    return jsonify({"subscribed": False})
