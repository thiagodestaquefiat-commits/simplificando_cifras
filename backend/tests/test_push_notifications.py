import json

import pytest

from app.database import db
from app.models import PushServerKey, PushSubscription
from tests.test_event_permissions import auth
from tests.test_event_invitations import create_leader_event

BASE = "/api/collaboration"
URL = BASE + "/events/event-sunday"


class FakeResponse:
    def __init__(self, status):
        self.status_code = status


@pytest.fixture()
def sent(app):
    calls = []

    def sender(subscription_info, data, **_kwargs):
        from pywebpush import WebPushException
        calls.append((subscription_info["endpoint"], json.loads(data)))
        if "gone" in subscription_info["endpoint"]:
            raise WebPushException("gone", response=FakeResponse(410))

    app.config.update(PUSH_SEND_INLINE=True, PUSH_SENDER=sender)
    return calls


def subscribe(client, account, endpoint):
    return client.post(BASE + "/push/subscriptions", headers=account,
                       json={"endpoint": endpoint, "keys": {"p256dh": "B" * 87, "auth": "a" * 22}})


@pytest.fixture()
def accounts(client, app):
    create_leader_event(client, app)
    leader, member = auth("signed-leader-user"), auth("signed-member-user")
    for person in ("member-user", "outsider"):
        assert client.get(BASE + "/me", headers=auth("signed-" + person)).status_code == 200
    invitation = client.post(URL + "/direct-invitations", headers=leader, json={"userId": "member-user", "role": "Vocal"}).get_json()["id"]
    assert client.post(BASE + f"/direct-invitations/{invitation}/respond", headers=member, json={"action": "accept"}).status_code == 200
    return leader, member


def test_public_key_is_created_once_and_requires_login(client, app, accounts):
    leader, _ = accounts
    first = client.get(BASE + "/push/public-key", headers=leader)
    assert first.status_code == 200
    key = first.json["publicKey"]
    assert len(key) == 87 and "=" not in key  # ponto P-256 não comprimido em base64url
    assert client.get(BASE + "/push/public-key", headers=leader).json["publicKey"] == key
    assert client.get(BASE + "/push/public-key").status_code == 401
    with app.app_context():
        assert PushServerKey.query.count() == 1


def test_subscription_is_validated_and_moves_with_the_account(client, app, accounts):
    leader, member = accounts
    assert subscribe(client, leader, "http://inseguro").status_code == 400
    assert client.post(BASE + "/push/subscriptions", headers=leader, json={"endpoint": "https://push.example/x", "keys": {}}).status_code == 400
    assert subscribe(client, leader, "https://push.example/aparelho").status_code == 200
    assert subscribe(client, leader, "https://push.example/aparelho").status_code == 200
    assert subscribe(client, member, "https://push.example/aparelho").status_code == 200  # mesmo celular, outra conta
    with app.app_context():
        rows = PushSubscription.query.all()
        assert len(rows) == 1 and rows[0].user_id == "member-user"
    assert client.delete(BASE + "/push/subscriptions", headers=member, json={"endpoint": "https://push.example/aparelho"}).status_code == 200
    with app.app_context():
        assert PushSubscription.query.count() == 0


def test_invitation_notifies_only_the_invited_person(client, app, accounts, sent):
    leader, member = accounts
    subscribe(client, leader, "https://push.example/lider")
    subscribe(client, auth("signed-outsider"), "https://push.example/convidado")
    response = client.post(URL + "/direct-invitations", headers=leader, json={"userId": "outsider", "role": "Baixo"})
    assert response.status_code == 201, response.json
    assert [endpoint for endpoint, _ in sent] == ["https://push.example/convidado"]
    payload = sent[0][1]
    assert "como baixista" in payload["body"] and payload["url"] == "./#convites"


def test_tone_change_notifies_members_but_not_who_changed(client, app, accounts, sent):
    leader, member = accounts
    subscribe(client, leader, "https://push.example/lider")
    subscribe(client, member, "https://push.example/membro")
    subscribe(client, member, "https://push.example/gone-membro")
    payload = client.get(URL, headers=leader).json
    payload["repertoire"][0]["shared"].update(key="A", chordSheet="Verso\nA D E", chordSheetKey="A")
    result = client.patch(URL + "/repertoire/item-one/shared", headers=leader,
                          json={"remoteVersion": payload["remoteVersion"], **payload["repertoire"][0]["shared"]})
    assert result.status_code == 200, result.json
    endpoints = sorted(endpoint for endpoint, _ in sent)
    assert endpoints == ["https://push.example/gone-membro", "https://push.example/membro"]
    message = sent[0][1]
    assert "tom oficial" in message["body"] and message["url"] == "./?escala=event-sunday"
    assert message["tag"] == "escala-event-sunday"
    with app.app_context():  # celular que descartou a inscrição (410) é removido
        assert sorted(row.endpoint for row in PushSubscription.query.all()) == ["https://push.example/lider", "https://push.example/membro"]


def test_failed_action_sends_nothing(client, app, accounts, sent):
    leader, member = accounts
    subscribe(client, leader, "https://push.example/lider")
    payload = client.get(URL, headers=leader).json
    payload["repertoire"][0]["shared"].update(key="A")
    result = client.patch(URL + "/repertoire/item-one/shared", headers=member,
                          json={"remoteVersion": payload["remoteVersion"], **payload["repertoire"][0]["shared"]})
    assert result.status_code >= 400
    assert sent == []


def test_leader_hears_when_someone_accepts(client, app, sent):
    create_leader_event(client, app)
    leader, outsider = auth("signed-leader-user"), auth("signed-outsider")
    assert client.get(BASE + "/me", headers=outsider).status_code == 200
    subscribe(client, leader, "https://push.example/lider")
    subscribe(client, outsider, "https://push.example/convidado")
    invitation = client.post(URL + "/direct-invitations", headers=leader, json={"userId": "outsider", "role": "Teclado"}).get_json()["id"]
    sent.clear()
    assert client.post(BASE + f"/direct-invitations/{invitation}/respond", headers=outsider, json={"action": "accept"}).status_code == 200
    assert [endpoint for endpoint, _ in sent] == ["https://push.example/lider"]
    assert "aceitou" in sent[0][1]["body"]
