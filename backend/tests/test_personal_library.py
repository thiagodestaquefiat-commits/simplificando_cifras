from app.models import PersonalSong
from test_event_permissions import auth, register


def song(index=1):
    return {
        "id": f"local-{index}", "title": f"Música {index}", "artist": "Equipe", "key": "C",
        "blocos": [{"l": "Refrão", "c": "C G Am F\nFrase"}],
        "editorData": {"sections": [{"type": "chorus", "lines": [{"lyrics": "Frase", "chords": [{"chord": "C", "position": 0}]}]}]},
        "fullChordSheet": {"visibility": "private", "source": "user_upload", "content": "C G\nLetra completa"},
    }


def test_sync_is_idempotent_isolated_and_preserves_payload(client, app):
    token_a = register(client, "library-a", "A")
    token_b = register(client, "library-b", "B")
    item = {"clientId": "client-a", "songData": song()}
    first = client.post("/api/library/songs/sync", headers=auth(token_a), json={"items": [item]})
    assert first.status_code == 200
    assert first.get_json()["results"][0]["outcome"] == "created"
    repeat = client.post("/api/library/songs/sync", headers=auth(token_a), json={"items": [item]})
    assert repeat.get_json()["results"][0]["outcome"] == "existing"
    listed = client.get("/api/library/songs", headers=auth(token_a)).get_json()["songs"]
    assert len(listed) == 1
    assert listed[0]["songData"] == song()
    assert client.get("/api/library/songs", headers=auth(token_b)).get_json()["songs"] == []
    with app.app_context():
        assert PersonalSong.query.count() == 1


def test_update_conflict_soft_delete_and_owner_from_token(client, app):
    token_a = register(client, "owner-a", "A")
    token_b = register(client, "owner-b", "B")
    created = client.put("/api/library/songs/stable-id", headers=auth(token_a), json={"songData": song()})
    assert created.status_code == 201
    version = created.get_json()["song"]["version"]
    changed = song(); changed["title"] = "Nova versão"
    updated = client.put("/api/library/songs/stable-id", headers=auth(token_a), json={"songData": changed, "expectedVersion": version})
    assert updated.status_code == 200 and updated.get_json()["song"]["version"] == version + 1
    conflict = client.put("/api/library/songs/stable-id", headers=auth(token_a), json={"songData": song(2), "expectedVersion": version})
    assert conflict.status_code == 409
    assert client.delete("/api/library/songs/stable-id", headers=auth(token_b)).status_code == 204
    assert len(client.get("/api/library/songs", headers=auth(token_a)).get_json()["songs"]) == 1
    assert client.delete("/api/library/songs/stable-id", headers=auth(token_a)).status_code == 204
    deleted = client.get("/api/library/songs", headers=auth(token_a)).get_json()["songs"]
    assert len(deleted) == 1
    assert deleted[0]["clientId"] == "stable-id"
    assert deleted[0]["deletedAt"] is not None
    assert deleted[0]["version"] == version + 2
    with app.app_context():
        stored = PersonalSong.query.one()
        assert stored.owner_user_id == "owner-a" and stored.deleted_at is not None


def test_batch_of_136_can_resume_after_partial_failure(client, app):
    token = register(client, "bulk-user", "Bulk")
    items = [{"clientId": f"client-{i}", "songData": song(i)} for i in range(136)]
    items[35] = {"clientId": "broken", "songData": {"title": ""}}
    result = client.post("/api/library/songs/sync", headers=auth(token), json={"items": items}).get_json()["results"]
    assert sum(item["outcome"] == "created" for item in result) == 135
    assert sum(item["outcome"] == "failed" for item in result) == 1
    retry = client.post("/api/library/songs/sync", headers=auth(token), json={"items": [{"clientId": "broken", "songData": song(35)}]})
    assert retry.get_json()["results"][0]["outcome"] == "created"
    assert len(client.get("/api/library/songs", headers=auth(token)).get_json()["songs"]) == 136
    with app.app_context():
        assert PersonalSong.query.count() == 136


def test_same_authenticated_owner_is_identical_on_two_devices(client, app):
    token = register(client, "shared-owner-x", "Shared")
    other_token = register(client, "different-owner-y", "Other")
    items = [{"clientId": f"shared-client-{index}", "songData": song(index)} for index in range(86)]
    assert client.post("/api/library/songs/sync", headers=auth(token), json={"items": items}).status_code == 200
    device_a = client.get("/api/library/songs", headers=auth(token)).get_json()["songs"]
    device_b = client.get("/api/library/songs", headers=auth(token)).get_json()["songs"]
    assert len(device_a) == len(device_b) == 86
    assert {item["clientId"] for item in device_a} == {item["clientId"] for item in device_b}
    diagnostic_a = client.get("/api/library/songs/diagnostics", headers=auth(token)).get_json()
    diagnostic_b = client.get("/api/library/songs/diagnostics", headers=auth(token)).get_json()
    assert diagnostic_a["auth"]["resolvedUserHash"] == diagnostic_b["auth"]["resolvedUserHash"]
    assert diagnostic_a["active"] == diagnostic_b["active"] == 86
    other = client.get("/api/library/songs/diagnostics", headers=auth(other_token)).get_json()
    assert other["active"] == 0
    assert other["auth"]["resolvedUserHash"] != diagnostic_a["auth"]["resolvedUserHash"]
    with app.app_context():
        assert {item.owner_user_id for item in PersonalSong.query.all()} == {"shared-owner-x"}


def test_authentication_is_required(client):
    assert client.get("/api/library/songs").status_code == 401
    assert client.get("/api/library/songs/diagnostics").status_code == 401
    assert client.post("/api/library/songs/sync", json={"items": []}).status_code == 401


def test_diagnostics_are_read_only_scoped_and_include_deleted(client, app):
    token_a = register(client, "diagnostic-a", "A")
    token_b = register(client, "diagnostic-b", "B")
    client.put("/api/library/songs/active-a", headers=auth(token_a), json={"songData": song(1)})
    client.put("/api/library/songs/deleted-a", headers=auth(token_a), json={"songData": song(2)})
    client.put("/api/library/songs/other-b", headers=auth(token_b), json={"songData": song(3)})
    client.delete("/api/library/songs/deleted-a", headers=auth(token_a))
    before = None
    with app.app_context():
        before = [(item.id, item.version, item.deleted_at) for item in PersonalSong.query.order_by(PersonalSong.id)]
    response = client.get("/api/library/songs/diagnostics", headers=auth(token_a))
    assert response.status_code == 200
    payload = response.get_json()
    assert payload["active"] == 1 and payload["deleted"] == 1
    assert payload["auth"]["provider"] == "local"
    assert len(payload["auth"]["resolvedUserHash"]) == 16
    assert payload["backend"]["databaseDialect"] == "sqlite"
    assert {item["clientId"] for item in payload["records"]} == {"active-a", "deleted-a"}
    assert all(item["createdAt"] and item["updatedAt"] for item in payload["records"])
    with app.app_context():
        after = [(item.id, item.version, item.deleted_at) for item in PersonalSong.query.order_by(PersonalSong.id)]
    assert after == before


def test_versions_listing_and_fetch_only_changed(client, app):
    token_a = register(client, "versions-a", "A")
    token_b = register(client, "versions-b", "B")
    items = [{"clientId": f"c{i}", "songData": song(i)} for i in range(3)]
    assert client.post("/api/library/songs/sync", headers=auth(token_a), json={"items": items}).status_code == 200
    client.post("/api/library/songs/sync", headers=auth(token_b), json={"items": [{"clientId": "c0", "songData": song(9)}]})
    light = client.get("/api/library/songs?fields=versions", headers=auth(token_a)).get_json()
    assert light["versionsOnly"] is True
    assert sorted(item["clientId"] for item in light["songs"]) == ["c0", "c1", "c2"]
    assert all("songData" not in item and item["version"] == 1 for item in light["songs"])
    full = client.get("/api/library/songs", headers=auth(token_a)).get_json()
    assert "versionsOnly" not in full and full["songs"][0]["songData"]
    fetched = client.post("/api/library/songs/fetch", headers=auth(token_a), json={"clientIds": ["c1", "c2", "nao-existe"]}).get_json()["songs"]
    assert sorted(item["clientId"] for item in fetched) == ["c1", "c2"] and fetched[0]["songData"]["title"].startswith("Música")
    # Só as músicas da própria conta (mesmo clientId em outra conta não vaza)
    other = client.post("/api/library/songs/fetch", headers=auth(token_b), json={"clientIds": ["c0", "c1"]}).get_json()["songs"]
    assert [item["songData"]["title"] for item in other] == ["Música 9"]
    assert client.post("/api/library/songs/fetch", headers=auth(token_a), json={"clientIds": "c1"}).status_code == 400
    assert client.post("/api/library/songs/fetch", headers=auth(token_a), json={"clientIds": []}).get_json()["songs"] == []
    assert client.post("/api/library/songs/fetch", json={"clientIds": ["c1"]}).status_code == 401
