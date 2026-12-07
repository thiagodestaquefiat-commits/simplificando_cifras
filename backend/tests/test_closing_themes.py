"""Encerramento do culto (Thiago, 06-07/12/2026): versículo/palavra/frase -> palavras e temas."""
from types import SimpleNamespace

import pytest

from app.services.closing_themes import ClosingThemes, parse_answer
from test_api import auth_headers


class FakeCompletions:
    def __init__(self, content):
        self.content, self.calls = content, []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=self.content))])


def fake_client(content):
    completions = FakeCompletions(content)
    return SimpleNamespace(chat=SimpleNamespace(completions=completions)), completions


def test_answer_keeps_only_short_words_and_known_themes():
    answer = parse_answer('{"palavras": ["Maravilhoso", "conselheiro", "príncipe da paz eterna e bela", "paz", "Paz"],'
                          ' "temas": ["adoracao", "Graça", "inventado", "presenca", "amor"]}')
    assert answer["palavras"] == ["maravilhoso", "conselheiro", "paz"]
    assert answer["temas"] == ["adoracao", "graca", "presenca"]
    assert parse_answer("isso não é json") == {"palavras": [], "temas": []}


def test_same_text_is_answered_from_cache():
    ClosingThemes._cache.clear()
    client, completions = fake_client('{"palavras": ["pastor", "descanso"], "temas": ["confianca"]}')
    service = ClosingThemes("", "deepseek-chat", client=client)
    first = service.expand("Salmo 23")
    second = service.expand("  salmo   23 ")
    assert first["palavras"] == ["pastor", "descanso"] and first["cache"] is False
    assert second["cache"] is True and len(completions.calls) == 1
    assert "<pregacao>Salmo 23</pregacao>" in completions.calls[0]["messages"][1]["content"]


def test_endpoint_requires_login_and_text(client):
    assert client.post("/api/encerramento/temas", json={"texto": "graça"}).status_code == 401
    response = client.post("/api/encerramento/temas", json={"texto": "  "}, headers=auth_headers(client))
    assert response.status_code == 400


def test_endpoint_returns_words(client):
    ClosingThemes._cache.clear()
    fake, _ = fake_client('{"palavras": ["fiel", "promessa"], "temas": ["fidelidade"]}')
    client.application.extensions["closing_themes"] = ClosingThemes("", "m", client=fake)
    try:
        response = client.post("/api/encerramento/temas", json={"texto": "Lamentações 3:22-23"}, headers=auth_headers(client))
    finally:
        client.application.extensions.pop("closing_themes", None)
    assert response.status_code == 200
    assert response.get_json() == {"texto": "Lamentações 3:22-23", "palavras": ["fiel", "promessa"], "temas": ["fidelidade"]}


def test_endpoint_failure_is_503_so_the_app_keeps_local_search(client):
    class Broken:
        def expand(self, text):
            raise RuntimeError("timeout")
    client.application.extensions["closing_themes"] = Broken()
    try:
        response = client.post("/api/encerramento/temas", json={"texto": "graça"}, headers=auth_headers(client))
    finally:
        client.application.extensions.pop("closing_themes", None)
    assert response.status_code == 503
    assert response.get_json()["erro"]["codigo"] == "temas_indisponiveis"
