from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import event as sa_event

from app.database import db
from app.models import EventChange, EventMember
from test_event_invitations import create_leader_event
from test_event_permissions import auth


BASE = "/api/collaboration"
URL = BASE + "/events/event-sunday"
LEADER = auth("signed-leader-user")
MEMBER = auth("signed-member-user")


def add_song(client, song_id):
    event = client.get(URL, headers=LEADER).json
    event["repertoire"].append({
        "id": "item-" + song_id, "songId": song_id, "shared": {"title": song_id, "key": "A"},
    })
    response = client.put(URL, headers=LEADER, json=event)
    assert response.status_code == 200, response.json
    return response.json


def join_event(client, method):
    if method == "link":
        invite = client.post(URL + "/invitations", headers=LEADER, json={"role": "Guitarra"})
        assert invite.status_code == 201, invite.json
        target = BASE + "/invitations/" + invite.json["token"] + "/accept"
        accepted = client.post(target, headers=MEMBER)
        assert accepted.status_code == 200, accepted.json
        return accepted.json
    if method == "search":
        invite = client.post(URL + "/direct-invitations", headers=LEADER,
                             json={"userId": "member-user", "role": "Guitarra"})
        assert invite.status_code == 201, invite.json
        target = BASE + "/direct-invitations/" + invite.json["id"] + "/respond"
        accepted = client.post(target, headers=MEMBER, json={"action": "accept"})
        assert accepted.status_code == 200, accepted.json
        return accepted.json["event"]

    event = client.get(URL, headers=LEADER).json
    event["members"].append({"id": "member-user", "name": "Integrante", "role": "Guitarra"})
    assert client.put(URL, headers=LEADER, json=event).status_code == 200
    return client.get(URL, headers=MEMBER).json


def song_notice(event, song_id):
    return next(notice for notice in event["notifications"] if notice.get("songId") == song_id)


@pytest.mark.parametrize("method", ["link", "search", "leader"])
def test_old_changes_are_history_and_new_changes_are_notices(client, app, method):
    create_leader_event(client, app)
    assert client.get(BASE + "/me", headers=MEMBER).status_code == 200
    add_song(client, "antes-da-entrada")
    joined = join_event(client, method)
    assert any(song["songId"] == "antes-da-entrada" for song in joined["repertoire"])
    assert song_notice(joined, "antes-da-entrada")["beforeMembership"] is True

    add_song(client, "depois-da-entrada")
    listing = client.get(BASE + "/events", headers=MEMBER)
    assert listing.status_code == 200
    event, = listing.json["events"]
    assert song_notice(event, "antes-da-entrada")["beforeMembership"] is True
    assert not song_notice(event, "depois-da-entrada").get("beforeMembership", False)
    assert not song_notice(client.get(URL, headers=LEADER).json, "antes-da-entrada").get("beforeMembership", False)


def test_uses_actual_order_for_changes_with_the_same_second(client, app, request):
    second = datetime.now(timezone.utc).replace(microsecond=0)

    def freeze_timestamp(_mapper, _conn, row):
        row.created_at = second

    for model in (EventChange, EventMember):
        sa_event.listen(model, "before_insert", freeze_timestamp)
        request.addfinalizer(lambda model=model: sa_event.remove(model, "before_insert", freeze_timestamp))
    create_leader_event(client, app)
    assert client.get(BASE + "/me", headers=MEMBER).status_code == 200
    add_song(client, "antes-no-mesmo-segundo")
    join_event(client, "search")
    add_song(client, "depois-no-mesmo-segundo")
    event = client.get(URL, headers=MEMBER).json
    before = song_notice(event, "antes-no-mesmo-segundo")
    after = song_notice(event, "depois-no-mesmo-segundo")
    assert before["createdAt"] == after["createdAt"] == second.isoformat()
    assert before["beforeMembership"] is True
    assert not after.get("beforeMembership", False)


def test_rejoin_uses_the_current_membership(client, app):
    create_leader_event(client, app)
    assert client.get(BASE + "/me", headers=MEMBER).status_code == 200
    join_event(client, "link")
    add_song(client, "na-primeira-participacao")
    assert not song_notice(client.get(URL, headers=MEMBER).json, "na-primeira-participacao").get("beforeMembership")
    assert client.delete(URL + "/members/me", headers=MEMBER).status_code == 204
    add_song(client, "enquanto-estava-fora")
    rejoined = join_event(client, "link")
    assert song_notice(rejoined, "na-primeira-participacao")["beforeMembership"] is True
    assert song_notice(rejoined, "enquanto-estava-fora")["beforeMembership"] is True
    add_song(client, "depois-de-voltar")
    assert not song_notice(client.get(URL, headers=MEMBER).json, "depois-de-voltar").get("beforeMembership")


def test_existing_membership_without_boundary_uses_saved_entry_date(client, app):
    create_leader_event(client, app)
    assert client.get(BASE + "/me", headers=MEMBER).status_code == 200
    add_song(client, "antes-da-entrada")
    join_event(client, "link")
    add_song(client, "depois-da-entrada")
    with app.app_context():
        # Representa um evento que existia antes desta correção.
        EventChange.query.filter_by(kind="audit.event.member.notice_boundary").delete()
        member = EventMember.query.filter_by(event_id="event-sunday", user_id="member-user").one()
        membership_start = member.created_at
        EventChange.query.filter_by(song_id="antes-da-entrada").one().created_at = membership_start - timedelta(seconds=2)
        EventChange.query.filter_by(song_id="depois-da-entrada").one().created_at = membership_start + timedelta(seconds=2)
        db.session.commit()
    event = client.get(URL, headers=MEMBER).json
    assert song_notice(event, "antes-da-entrada")["beforeMembership"] is True
    assert not song_notice(event, "depois-da-entrada").get("beforeMembership", False)
