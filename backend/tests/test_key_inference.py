"""Mesmos exemplos de tests/key-inference.test.js (o app usa a mesma regra)."""
import pytest

from app.schemas.resumo_harmonico import ResumoHarmonicoResponse
from app.services.ia_service import IaService
from app.services.key_inference import infer_key, key_conflicts
from app.services.web_search import ChordSheetHit


@pytest.mark.parametrize("chords,key", [
    ("D A E", "A"), ("D A E D A E", "A"), ("D A E D A E D A D", "A"), ("G Em C D", "G"), ("C G Am F", "C"),
    ("Am F C G Am", "Am"), ("F# C# Ebm B", "F#"), ("C G D C G C", "G"), ("C F C G", "C"),
])
def test_infer_key(chords, key):
    assert infer_key(chords.split()) == key


@pytest.mark.parametrize("key,chords,expected", [
    ("C", "D A E", True), ("A", "F#9 C# B9 C# Ebm", True), ("A", "D A E", False), ("D", "D A E", False),
    ("G", "G F C D", False), ("Am", "Am F G E", False), ("C", "G D", False), (None, "D A E", False),
])
def test_key_conflicts(key, chords, expected):
    assert key_conflicts(key, chords.split()) is expected


def summary(chords, tom=None, capo=None):
    return ResumoHarmonicoResponse.model_validate({
        "titulo": "Teste", "tom": tom, "capotraste": capo, "confianca": "alta", "observacoes": [],
        "harmonicSummary": {"blocos": [{"acordes": chords.split(), "repeticoes": None, "fraseGuia": None}]},
    })


def test_wrong_page_key_is_replaced_by_the_key_of_the_chords():
    """"Quando ele vem": o leitor pegou um C solto da página, com a cifra em D A E."""
    result = summary("D A E", tom="C")
    IaService._apply_page_key_and_capo(result, ChordSheetHit("D A E", "https://x", "cifraclub", key="C"))
    assert result.tom == "A"
    assert "estimado" in result.observacoes[0]


def test_right_page_key_with_capo_is_kept():
    result = summary("C G Am F", tom="D")
    IaService._apply_page_key_and_capo(result, ChordSheetHit("C G", "https://x", "cifraclub", key="D", capo=2))
    assert (result.tom, result.capotraste) == ("D", 2)


@pytest.mark.parametrize("tom,capo,expected", [(None, None, "A"), ("C", None, "A"), (None, 2, "B"), ("D", None, "D")])
def test_file_or_text_without_key_is_estimated(tom, capo, expected):
    result = summary("D A E", tom=tom, capo=capo)
    IaService._fill_missing_key(result)
    assert result.tom == expected
