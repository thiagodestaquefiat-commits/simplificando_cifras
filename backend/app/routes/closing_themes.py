# MANUTENÇÃO: Encerramento do culto: transforma versículo/palavra/frase da pregação em palavras e temas.
# MANUTENÇÃO: Exige login e tem limite próprio; não grava nada. Falha da IA não bloqueia o app: a busca
# MANUTENÇÃO: por palavra nas letras continua funcionando no aparelho, inclusive offline.
from __future__ import annotations

from flask import Blueprint, current_app, jsonify, request

from .. import limiter
from ..errors import ApiError
from ..services.closing_themes import ClosingThemes, clean_query
from ..services.collaboration_auth import authenticated


blueprint = Blueprint("closing_themes", __name__, url_prefix="/api")


def _rate_limit() -> str:
    return current_app.config.get("CLOSING_THEMES_RATE_LIMIT", "30 per hour")


@blueprint.post("/encerramento/temas")
@limiter.limit(_rate_limit)
@authenticated
def closing_themes():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        raise ApiError("entrada_invalida", "Envie um objeto JSON válido.", 400)
    text = clean_query(payload.get("texto"))
    if not text:
        raise ApiError("texto_vazio", "Digite um versículo, uma palavra-chave ou uma frase.", 400)
    try:
        service = current_app.extensions.get("closing_themes") or ClosingThemes.from_config(current_app.config)
        answer = service.expand(text)
    except ValueError as error:
        raise ApiError("servico_nao_configurado", "A busca por temas não está configurada.", 503) from error
    except Exception as error:  # noqa: BLE001 - o app segue com a busca local
        current_app.logger.warning("closing_themes_failed=%s", error.__class__.__name__)
        raise ApiError("temas_indisponiveis", "Não foi possível buscar os temas agora.", 503) from error
    return jsonify({"texto": text, "palavras": answer["palavras"], "temas": answer["temas"]}), 200
