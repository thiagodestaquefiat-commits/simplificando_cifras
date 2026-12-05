import pytest

from app.models import EventChange
from app.services.event_change_notices import is_sheet_transposition
from app.services.preparation_receipts import content_identity
from tests.test_event_permissions import auth, event_payload, register


URL = "/api/collaboration/events/event-sunday"


@pytest.fixture()
def event_accounts(client):
    leader = auth(register(client, "leader-user", "Líder"))
    member = auth(register(client, "member-user", "Integrante"))
    created = client.post("/api/collaboration/events", headers=leader, json=event_payload())
    assert created.status_code == 201, created.json
    return leader, member


def event_for(client, account):
    response = client.get(URL, headers=account)
    assert response.status_code == 200, response.json
    return response.json


def new_notices(before, after):
    previous = {notice["id"] for notice in before["notifications"]}
    return [notice for notice in after["notifications"] if notice["id"] not in previous]


@pytest.mark.parametrize("edited_sheet,mentions_sheet", [
    ("Verso\nA D E", False),
    ("Verso\nA D Bm", True),
    ("Refrão\nA D E", True),
])
@pytest.mark.parametrize("route", ["inline", "full-event"])
def test_one_notice_for_tone_and_sheet_with_audit_preserved(client, app, event_accounts, edited_sheet, mentions_sheet, route):
    leader, member = event_accounts
    before = event_for(client, member)
    payload = event_for(client, leader)
    payload["repertoire"][0]["shared"].update(key="A", chordSheet=edited_sheet, chordSheetKey="A")
    if route == "inline":
        result = client.patch(URL + "/repertoire/item-one/shared", headers=leader,
                              json={"remoteVersion": payload["remoteVersion"], **payload["repertoire"][0]["shared"]})
    else:
        result = client.put(URL, headers=leader, json=payload)
    assert result.status_code == 200, result.json
    current = event_for(client, member)
    notice, = new_notices(before, current)
    assert notice["changeType"] == "KEY_CHANGED"
    assert "de G para A" in notice["summary"]
    assert ("a cifra" in notice["summary"]) == mentions_sheet
    assert not new_notices(current, event_for(client, member)), "reler não recria avisos"
    with app.app_context():
        audit = EventChange.query.filter_by(event_id="event-sunday", song_id="song-1", change_type="STRUCTURE_CHANGED").one()
        assert audit.kind == "audit.repertoire.structure.updated"
        assert audit.before_value == content_identity("Verso\nG C D")
        assert audit.after_value == content_identity(edited_sheet)


def test_adding_one_song_does_not_also_announce_event_update(client, event_accounts):
    leader, member = event_accounts
    before = event_for(client, member)
    payload = event_for(client, leader)
    payload["repertoire"].append({"id": "item-three", "songId": "song-3",
                                   "shared": {"title": "Música nova", "key": "C", "chordSheet": "C F G"}})
    response = client.put(URL, headers=leader, json=payload)
    assert response.status_code == 200, response.json
    after_addition = event_for(client, member)
    notice, = new_notices(before, after_addition)
    assert notice["kind"] == "repertoire.song.added"
    assert "Música nova" in notice["summary"]

    # O mesmo snapshot, reenviado sem alterações, não cria um novo aviso.
    response = client.put(URL, headers=leader, json=event_for(client, leader))
    assert response.status_code == 200, response.json
    assert not new_notices(after_addition, event_for(client, member))

    payload = event_for(client, leader)
    payload["repertoire"].reverse()
    response = client.put(URL, headers=leader, json=payload)
    assert response.status_code == 200, response.json
    after_order = event_for(client, member)
    order_notice, = new_notices(after_addition, after_order)
    assert order_notice["kind"] == "repertoire.order.updated"
    assert order_notice["id"] != notice["id"]

    payload = event_for(client, leader)
    payload["title"] = "Culto de sábado"
    response = client.put(URL, headers=leader, json=payload)
    assert response.status_code == 200, response.json
    details_notice, = new_notices(after_order, event_for(client, member))
    assert details_notice["kind"] == "event.updated"


def test_separate_edits_to_the_same_song_keep_separate_notices(client, event_accounts):
    leader, member = event_accounts
    before = event_for(client, member)
    for edits in [{"key": "A", "chordSheet": "Verso\nA D E", "chordSheetKey": "A"},
                  {"chordSheet": "Refrão\nA Bm E"}]:
        current = event_for(client, leader)
        response = client.patch(URL + "/repertoire/item-one/shared", headers=leader,
                                json={**current["repertoire"][0]["shared"], **edits,
                                      "remoteVersion": current["remoteVersion"]})
        assert response.status_code == 200, response.json
    notices = new_notices(before, event_for(client, member))
    assert {notice["changeType"] for notice in notices} == {"KEY_CHANGED", "STRUCTURE_CHANGED"}
    assert len({notice["id"] for notice in notices}) == 2
    assert client.get(URL + "/messages", headers=member).json["messages"] == []


@pytest.mark.parametrize("new_sheet,expected", [
    ("O verso\n| A D/F# E7 (2x) |", True),
    ("O verso\n| A D/G E7 (2x) |", False),
    ("O verso\n| A D/F# E (2x) |", False),
    ("O verso\n| A D/F# E7 (3x) |", False),
    ("Outro verso\n| A D/F# E7 (2x) |", False),
])
def test_transposition_checks_inversions_lyrics_and_repetition(new_sheet, expected):
    assert is_sheet_transposition("O verso\n| G C/E D7 (2x) |", new_sheet, "G", "A") is expected
