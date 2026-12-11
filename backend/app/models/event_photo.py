from sqlalchemy.dialects.mysql import MEDIUMTEXT
from ..database import db


class EventPhoto(db.Model):
    __tablename__ = "event_photos"
    event_id = db.Column(db.String(80), db.ForeignKey("events.id", ondelete="CASCADE"), primary_key=True)
    data_url = db.Column(db.Text().with_variant(MEDIUMTEXT(), "mysql", "mariadb"), nullable=True)
