from datetime import datetime, timezone

from ..database import db


def _now():
    return datetime.now(timezone.utc)


class PushSubscription(db.Model):
    """Celular/navegador que aceitou receber notificações do ROUDY (Web Push)."""

    __tablename__ = "push_subscriptions"
    id = db.Column(db.String(36), primary_key=True)
    user_id = db.Column(db.String(80), db.ForeignKey("collaboration_users.id", ondelete="CASCADE"), nullable=False, index=True)
    # O endereço pode passar de 500 caracteres: a unicidade fica no hash.
    endpoint_hash = db.Column(db.String(64), nullable=False, unique=True)
    endpoint = db.Column(db.Text, nullable=False)
    p256dh = db.Column(db.String(200), nullable=False)
    auth = db.Column(db.String(100), nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=_now)
    updated_at = db.Column(db.DateTime(timezone=True), nullable=False, default=_now)
    failures = db.Column(db.Integer, nullable=False, default=0)


class PushServerKey(db.Model):
    """Chave VAPID do servidor, criada uma única vez (sem variável de ambiente para configurar)."""

    __tablename__ = "push_server_keys"
    id = db.Column(db.Integer, primary_key=True)
    private_pem = db.Column(db.Text, nullable=False)
    public_key = db.Column(db.String(200), nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=_now)
