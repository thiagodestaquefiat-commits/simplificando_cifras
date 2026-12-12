from __future__ import annotations

from app.database import db
from app.models import Event, EventChange, EventMember, EventRepertoireItem, PersonalRepertoireOverride, SongReviewReceipt


def register(client, user_id: str, name: str) -> str:
    response = client.post("/api/collaboration/users", json={"id": user_id, "name": name})
    assert response.status_code == 201, response.get_json()
    return response.get_json()["accessToken"]


def auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def event_payload() -> dict:
    return {
        "id": "event-sunday",
        "title": "Culto de domingo",
        "date": "2026-09-06",
        "time": "19:00",
        "location": "Igreja Central",
        "eventLocation": {
            "name": "Igreja Central", "formattedAddress": "Rua das Flores, 100, Blumenau, SC, Brasil",
            "street": "Rua das Flores", "streetNumber": "100", "district": "Centro",
            "city": "Blumenau", "state": "Santa Catarina", "postalCode": "89000-000",
            "country": "Brasil", "latitude": -26.9187, "longitude": -49.066,
            "placeId": "place-church-1", "provider": "geoapify",
        },
        "description": "Passagem às 18h",
        "leaderId": "leader-user",
        "members": [
            {"id": "leader-user", "name": "Líder", "role": "Violão"},
            {"id": "member-user", "name": "Integrante", "role": "Vocal"},
        ],
        "repertoire": [
            {"id": "item-one", "songId": "song-1", "order": 0, "shared": {"title": "Canção oficial", "artist": "Equipe", "key": "G", "capo": "2", "chordSheet": "Verso\nG C D", "notes": "Oficial"}},
            {"id": "item-two", "songId": "song-2", "order": 1, "shared": {"key": "C", "notes": "Final"}},
        ],
    }


def test_personal_override_is_private_and_shared_edit_requires_leader(client, app):
    leader = register(client, "leader-user", "Líder")
    member = register(client, "member-user", "Integrante")
    outsider = register(client, "outsider-user", "Visitante")

    created = client.post("/api/collaboration/events", headers=auth(leader), json=event_payload())
    assert created.status_code == 201, created.get_json()
    assert created.get_json()["permissions"]["canEditShared"] is True
    assert created.get_json()["eventLocation"]["placeId"] == "place-church-1"
    assert created.get_json()["eventLocation"]["latitude"] == -26.9187

    denied = client.patch(
        "/api/collaboration/events/event-sunday/repertoire/item-one/shared",
        headers=auth(member),
        json={"key": "D", "notes": "Tentativa"},
    )
    assert denied.status_code == 403
    assert denied.get_json()["erro"]["codigo"] == "somente_lider"
    assert client.put("/api/collaboration/events/event-sunday", headers=auth(member), json=event_payload()).status_code == 403
    assert client.delete("/api/collaboration/events/event-sunday", headers=auth(member)).status_code == 403
    assert client.get("/api/collaboration/events/event-sunday", headers=auth(outsider)).status_code == 403

    personal = client.put(
        "/api/collaboration/events/event-sunday/repertoire/item-one/personal",
        headers=auth(member),
        json={"title": "Minha versão", "artist": "Equipe", "key": "A", "capo": "0", "chordSheet": "Verso\nA D E", "notes": "Somente para minha voz"},
    )
    assert personal.status_code == 200, personal.get_json()
    member_item = personal.get_json()["repertoire"][0]
    assert member_item["personal"]["key"] == "A"
    assert member_item["personal"]["title"] == "Minha versão"
    assert member_item["personal"]["chordSheet"] == "Verso\nA D E"
    assert member_item["shared"]["key"] == "G"

    leader_view = client.get("/api/collaboration/events/event-sunday", headers=auth(leader)).get_json()
    assert leader_view["repertoire"][0]["personal"] is None
    assert leader_view["repertoire"][0]["shared"]["key"] == "G"

    shared = client.patch(
        "/api/collaboration/events/event-sunday/repertoire/item-one/shared",
        headers=auth(leader),
        json={"remoteVersion": leader_view["remoteVersion"], "title": "Novo título oficial", "artist": "Banda", "key": "D", "capo": "1", "chordSheet": "Refrão\nD G A", "notes": "Novo oficial"},
    )
    assert shared.status_code == 200, shared.get_json()
    member_view = client.get("/api/collaboration/events/event-sunday", headers=auth(member)).get_json()
    assert member_view["repertoire"][0]["shared"]["key"] == "D"
    assert member_view["repertoire"][0]["shared"]["title"] == "Novo título oficial"
    assert member_view["repertoire"][0]["shared"]["chordSheet"] == "Refrão\nD G A"
    assert member_view["repertoire"][0]["personal"]["key"] == "A"
    # Cada campo musical alterado gera sua própria notificação; a do tom precisa existir.
    key_change = next(item for item in member_view["notifications"] if item["kind"] == "repertoire.key.updated")
    assert "tom oficial" in key_change["summary"]
    assert "G para D" in key_change["summary"]

    with app.app_context():
        assert Event.query.count() == 1
        assert EventMember.query.count() == 2
        assert EventRepertoireItem.query.count() == 2
        assert PersonalRepertoireOverride.query.count() == 1


def test_event_chat_hides_legacy_notices_before_pagination(client, app):
    from app.models import EventMessage
    leader = register(client, "leader-user", "Líder")
    register(client, "member-user", "Integrante")
    assert client.post("/api/collaboration/events", headers=auth(leader), json=event_payload()).status_code == 201
    url = "/api/collaboration/events/event-sunday/messages"
    assert client.post(url, headers=auth(leader), json={"clientId": "conversation", "type": "text", "content": "Vamos ensaiar?"}).status_code == 201
    # Simula registros de versões anteriores sem apagar o histórico do banco.
    with app.app_context():
        db.session.add_all([EventMessage(id=f"legacy-{i}", event_id="event-sunday", sender_id="leader-user", sender_name="Líder", message_type="system", content="Alterou o tom") for i in range(10)])
        db.session.commit()
    result = client.get(url + "?limit=1", headers=auth(leader))
    assert [m["id"] for m in result.get_json()["messages"]] == ["conversation"]
    with app.app_context():
        assert EventMessage.query.count() == 11


def test_event_chat_persists_across_members_and_protects_authorship(client):
    leader = register(client, "leader-user", "Líder")
    member = register(client, "member-user", "Integrante")
    outsider = register(client, "outsider-user", "Visitante")
    assert client.post("/api/collaboration/events", headers=auth(leader), json=event_payload()).status_code == 201

    sent = client.post(
        "/api/collaboration/events/event-sunday/messages",
        headers=auth(member),
        json={"clientId": "message-device-b", "type": "text", "content": "Olá, equipe!"},
    )
    assert sent.status_code == 201, sent.get_json()
    assert sent.get_json()["sender"]["id"] == "member-user"

    leader_messages = client.get("/api/collaboration/events/event-sunday/messages", headers=auth(leader))
    assert leader_messages.status_code == 200
    assert [item["content"] for item in leader_messages.get_json()["messages"]] == ["Olá, equipe!"]
    assert client.get("/api/collaboration/events/event-sunday/messages", headers=auth(outsider)).status_code == 403

    shared_song = client.post(
        "/api/collaboration/events/event-sunday/messages",
        headers=auth(member),
        json={"clientId": "song-message-device-b", "type": "song", "song": {
            "id": "song-1", "title": "A alegria", "artist": "MORADA", "key": "A",
            "coverUrl": "https://example.com/cover.jpg", "blocos": [{"c": "A D", "l": "A alegria"}],
        }},
    )
    assert shared_song.status_code == 201, shared_song.get_json()
    assert shared_song.get_json()["song"]["title"] == "A alegria"
    assert shared_song.get_json()["poll"] is None
    refreshed = client.get("/api/collaboration/events/event-sunday/messages", headers=auth(leader)).get_json()["messages"]
    assert refreshed[1]["type"] == "song"
    assert refreshed[1]["song"]["blocos"][0]["c"] == "A D"

    full_song = client.post(
        "/api/collaboration/events/event-sunday/messages",
        headers=auth(member),
        json={"clientId": "song-full-device-b", "type": "song", "song": {
            "title": "Bondade de Deus", "artist": "Isaías Saad", "blocos": [],
            "data": {"title": "Bondade de Deus", "artist": "Isaías Saad", "key": "G", "bpm": 68,
                     "fullChordSheet": {"content": "G\nTe amo, Deus", "format": "chordpro"}, "librarySync": {"x": 1}},
        }},
    )
    assert full_song.status_code == 201, full_song.get_json()
    data = full_song.get_json()["song"]["data"]
    assert data["fullChordSheet"]["content"].startswith("G")
    assert "librarySync" not in data

    shared_playlist = client.post(
        "/api/collaboration/events/event-sunday/messages",
        headers=auth(member),
        json={"clientId": "playlist-message-device-b", "type": "playlist", "attachment": {
            "id": "playlist-1", "title": "Ensaio de domingo", "subtitle": "Playlist ROUDY", "count": "3 músicas",
        }},
    )
    assert shared_playlist.status_code == 201, shared_playlist.get_json()
    assert shared_playlist.get_json()["attachment"]["title"] == "Ensaio de domingo"

    shared_file = client.post(
        "/api/collaboration/events/event-sunday/messages",
        headers=auth(member),
        json={"clientId": "file-message-device-b", "type": "file", "attachment": {
            "title": "Escala de domingo.pdf", "fileName": "Escala de domingo.pdf", "mimeType": "application/pdf",
            "url": "data:application/pdf;base64,JVBERi0=",
        }},
    )
    assert shared_file.status_code == 201, shared_file.get_json()
    assert shared_file.get_json()["attachment"]["fileName"] == "Escala de domingo.pdf"

    denied = client.patch(
        "/api/collaboration/events/event-sunday/messages/message-device-b",
        headers=auth(leader), json={"action": "edit", "content": "Alteração indevida"},
    )
    assert denied.status_code == 403

    reacted = client.patch(
        "/api/collaboration/events/event-sunday/messages/message-device-b",
        headers=auth(leader), json={"action": "react", "emoji": "👍"},
    )
    assert reacted.status_code == 200
    assert reacted.get_json()["reactions"]["👍"] == ["leader-user"]

    edited = client.patch(
        "/api/collaboration/events/event-sunday/messages/message-device-b",
        headers=auth(member), json={"action": "edit", "content": "Olá, equipe atualizada!"},
    )
    assert edited.status_code == 200
    assert edited.get_json()["content"] == "Olá, equipe atualizada!"


def test_leader_can_transfer_leadership_and_new_leader_receives_permissions(client):
    leader = register(client, "leader-user", "Líder")
    member = register(client, "member-user", "Integrante")
    created = client.post("/api/collaboration/events", headers=auth(leader), json=event_payload()).get_json()

    update = {**created, "leaderId": "member-user"}
    denied_transfer = client.put("/api/collaboration/events/event-sunday", headers=auth(leader), json=update)
    assert denied_transfer.status_code == 403
    assert denied_transfer.get_json()["erro"]["codigo"] == "transferencia_exclusiva"
    transferred = client.patch(
        "/api/collaboration/events/event-sunday/leader",
        headers=auth(leader), json={"leaderId": "member-user", "remoteVersion": created["remoteVersion"]},
    )
    assert transferred.status_code == 200, transferred.get_json()
    transferred_body = transferred.get_json()
    assert transferred_body["leaderId"] == "member-user"
    assert transferred_body["creatorId"] == "leader-user"
    assert any(item["kind"] == "event.leader.transferred" for item in transferred_body["notifications"])
    assert client.patch(
        "/api/collaboration/events/event-sunday/leader",
        headers=auth(leader), json={"leaderId": "leader-user", "remoteVersion": transferred_body["remoteVersion"]},
    ).status_code == 403
    update = {**transferred_body, "leaderId": "member-user"}
    update["repertoire"] = list(reversed(update["repertoire"]))
    reordered = client.put("/api/collaboration/events/event-sunday", headers=auth(member), json=update)
    assert reordered.status_code == 200, reordered.get_json()
    body = reordered.get_json()
    assert body["leaderId"] == "member-user"
    assert [item["id"] for item in body["repertoire"]] == ["item-two", "item-one"]

    old_leader_denied = client.patch(
        "/api/collaboration/events/event-sunday/repertoire/item-one/shared",
        headers=auth(leader),
        json={"key": "F", "notes": ""},
    )
    assert old_leader_denied.status_code == 403
    assert client.delete("/api/collaboration/events/event-sunday", headers=auth(leader)).status_code == 403
    assert client.delete("/api/collaboration/events/event-sunday", headers=auth(member)).status_code == 204


def test_member_can_leave_event_without_deleting_it_and_leader_cannot_leave(client, app):
    leader = register(client, "leader-user", "Líder")
    member = register(client, "member-user", "Integrante")
    assert client.post("/api/collaboration/events", headers=auth(leader), json=event_payload()).status_code == 201

    denied = client.delete("/api/collaboration/events/event-sunday/members/me", headers=auth(leader))
    assert denied.status_code == 403
    assert denied.get_json()["erro"]["codigo"] == "lider_nao_pode_sair"

    left = client.delete("/api/collaboration/events/event-sunday/members/me", headers=auth(member))
    assert left.status_code == 204
    assert client.get("/api/collaboration/events/event-sunday", headers=auth(member)).status_code == 403

    leader_view = client.get("/api/collaboration/events/event-sunday", headers=auth(leader))
    assert leader_view.status_code == 200
    body = leader_view.get_json()
    assert [item["id"] for item in body["members"]] == ["leader-user"]
    assert any(item["kind"] == "event.member.left" and item["actorId"] == "member-user" for item in body["notifications"])
    with app.app_context():
        assert Event.query.count() == 1
        assert EventMember.query.filter_by(event_id="event-sunday").count() == 1


def test_song_addition_creates_structured_change_without_preparation_receipt(client, app):
    leader = register(client, "leader-user", "Líder")
    register(client, "member-user", "Integrante")
    created = client.post("/api/collaboration/events", headers=auth(leader), json=event_payload()).get_json()
    update = {**created, "repertoire": [*created["repertoire"], {
        "id": "item-three", "songId": "song-3", "order": 2,
        "shared": {"title": "Música nova", "artist": "Equipe", "key": "D", "capo": "0", "chordSheet": "D G", "notes": ""},
    }]}

    response = client.put("/api/collaboration/events/event-sunday", headers=auth(leader), json=update)
    assert response.status_code == 200, response.get_json()
    body = response.get_json()
    additions = [change for change in body["notifications"] if change["changeType"] == "SONG_ADDED" and change["songId"] == "song-3"]
    assert len(additions) == 1
    assert additions[0]["after"] == {"repertoireItemId": "item-three", "songId": "song-3"}
    assert additions[0]["createdAt"]
    assert next(item for item in body["repertoire"] if item["id"] == "item-three")["preparation"]["state"] == "NOT_STARTED"
    with app.app_context():
        change = EventChange.query.filter_by(event_id="event-sunday", song_id="song-3", change_type="SONG_ADDED").one()
        assert change.after_value["repertoireItemId"] == "item-three"
        assert change.created_at is not None
        assert SongReviewReceipt.query.filter_by(event_id="event-sunday").count() == 0


def test_version_conflict_does_not_overwrite_shared_repertoire(client):
    leader = register(client, "leader-user", "Líder")
    register(client, "member-user", "Integrante")
    created = client.post("/api/collaboration/events", headers=auth(leader), json=event_payload()).get_json()
    first = client.patch(
        "/api/collaboration/events/event-sunday/repertoire/item-one/shared",
        headers=auth(leader),
        json={"remoteVersion": created["remoteVersion"], "key": "D", "notes": "Atual"},
    )
    assert first.status_code == 200
    stale = client.patch(
        "/api/collaboration/events/event-sunday/repertoire/item-one/shared",
        headers=auth(leader),
        json={"remoteVersion": created["remoteVersion"], "key": "E", "notes": "Desatualizado"},
    )
    assert stale.status_code == 409
    current = client.get("/api/collaboration/events/event-sunday", headers=auth(leader)).get_json()
    assert current["repertoire"][0]["shared"]["key"] == "D"


def test_event_keeps_backend_identifier_validation_and_accepts_encoded_local_song_id(client):
    leader = register(client, "leader-user", "Líder")
    invalid = event_payload()
    invalid["members"] = [invalid["members"][0]]
    invalid["repertoire"] = [{"id": "item-local", "songId": "Na Sua Estante / Pitty", "order": 0, "shared": {}}]
    rejected = client.post("/api/collaboration/events", headers=auth(leader), json=invalid)
    assert rejected.status_code == 400
    assert rejected.get_json()["erro"]["codigo"] == "entrada_invalida"

    encoded = {**invalid, "id": "event-encoded"}
    encoded["repertoire"] = [{"id": "item-local", "songId": "scid64_TmEgU3VhIEVzdGFudGUgLyBQaXR0eQ", "order": 0, "shared": {}}]
    created = client.post("/api/collaboration/events", headers=auth(leader), json=encoded)
    assert created.status_code == 201, created.get_json()
    assert created.get_json()["repertoire"][0]["songId"] == "scid64_TmEgU3VhIEVzdGFudGUgLyBQaXR0eQ"


def test_unregistered_members_and_invalid_versions_are_rejected(client):
    leader = register(client, "leader-user", "Líder")
    payload = event_payload()
    missing_member = client.post("/api/collaboration/events", headers=auth(leader), json=payload)
    assert missing_member.status_code == 400
    assert missing_member.get_json()["erro"]["codigo"] == "membro_nao_registrado"

    register(client, "member-user", "Integrante")
    created = client.post("/api/collaboration/events", headers=auth(leader), json=payload)
    assert created.status_code == 201
    invalid_version = client.patch(
        "/api/collaboration/events/event-sunday/repertoire/item-one/shared",
        headers=auth(leader),
        json={"remoteVersion": "não-numérica", "key": "D", "notes": ""},
    )
    assert invalid_version.status_code == 400
    assert invalid_version.get_json()["erro"]["codigo"] == "entrada_invalida"
    missing_item = client.delete(
        "/api/collaboration/events/event-sunday/repertoire/item-inexistente/personal",
        headers=auth(leader),
    )
    assert missing_item.status_code == 404


def test_explicit_legacy_migration_preserves_event_repertoire_and_unregistered_member(client):
    owner = register(client, "owner-user", "Proprietário")
    payload = event_payload()
    payload.update({"id": "legacy-event", "leaderId": "owner-user", "legacyMigration": True})
    payload.update({
        "createdAt": "2026-07-24T10:00:00+00:00",
        "updatedAt": "2026-08-01T12:30:00+00:00",
        "notifications": [{
            "id": "legacy-change-1", "actorId": "owner-user", "actorName": "Proprietário",
            "kind": "event.updated", "summary": "Reordenou o repertório",
            "createdAt": "2026-08-01T12:30:00+00:00",
        }],
    })
    payload["members"] = [
        {"id": "owner-user", "name": "Proprietário", "role": "Liderança"},
        {"id": "legacy-member", "name": "Integrante legado", "role": "Vocal"},
    ]
    created = client.post("/api/collaboration/events", headers=auth(owner), json=payload)
    assert created.status_code == 201, created.get_json()
    body = created.get_json()
    assert body["id"] == "legacy-event"
    assert [item["id"] for item in body["repertoire"]] == ["item-one", "item-two"]
    assert [item["songId"] for item in body["repertoire"]] == ["song-1", "song-2"]
    assert [item["order"] for item in body["repertoire"]] == [0, 1]
    assert any(member["id"] == "legacy-member" for member in body["members"])
    assert body["createdAt"].startswith("2026-07-24T10:00:00")
    assert body["updatedAt"].startswith("2026-08-01T12:30:00")
    assert body["notifications"][0]["id"] == "legacy-change-1"


def test_event_with_base64_member_avatar_is_created_without_the_photo(client):
    leader = register(client, "leader-user", "Líder")
    register(client, "member-user", "Integrante")
    payload = event_payload()
    payload["members"][0]["avatarUrl"] = "data:image/jpeg;base64," + "A" * 5000
    payload["members"][1]["avatarUrl"] = "https://lh3.googleusercontent.com/a/foto"

    created = client.post("/api/collaboration/events", headers=auth(leader), json=payload)
    assert created.status_code == 201, created.get_json()
    avatars = {member["id"]: member["avatarUrl"] for member in created.get_json()["members"]}
    assert avatars["leader-user"] is None
    assert avatars["member-user"] == "https://lh3.googleusercontent.com/a/foto"


def test_update_drops_member_whose_account_was_deleted(client):
    """Diagnóstico no celular (07/12/2026): integrante que excluiu a conta travava a escala para sempre
    com membro_nao_registrado; as mudanças do líder nunca chegavam ao servidor."""
    from app.database import db
    from app.models import CollaborationUser, EventMember

    leader = register(client, "leader-user", "Líder")
    register(client, "member-user", "Integrante")
    payload = event_payload()
    created = client.post("/api/collaboration/events", headers=auth(leader), json=payload)
    assert created.status_code == 201, created.get_json()
    with client.application.app_context():
        EventMember.query.filter_by(user_id="member-user").delete()
        db.session.delete(db.session.get(CollaborationUser, "member-user"))
        db.session.commit()

    update = {**payload, "title": "Culto de domingo (atualizado)", "remoteVersion": created.get_json()["remoteVersion"]}
    response = client.put("/api/collaboration/events/event-sunday", headers=auth(leader), json=update)
    assert response.status_code == 200, response.get_json()
    body = response.get_json()
    assert body["title"] == "Culto de domingo (atualizado)"
    assert [member["id"] for member in body["members"]] == ["leader-user"]
