"""Buscas e leituras em paralelo; gravações uma de cada vez.

O servidor atendia um pedido por vez: uma busca lenta no Cifra Club travava o app de todo mundo.
Agora o gunicorn usa várias threads, mas as gravações (biblioteca, escalas, playlists...) continuam
em fila, como sempre foram: a conferência de versão da sincronização conta com isso.
Vale para 1 processo; não aumentar --workers sem travar essas gravações no banco.
"""
from __future__ import annotations

import threading

READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
# POSTs que passam o tempo esperando outro serviço (Cifra Club, IA): não podem segurar a fila.
SLOW_LOOKUPS = ("/api/music-sources/search", "/api/resumo-harmonico", "/api/assistant/resolve",
                "/api/encerramento/temas")


class SerializedWrites:
    def __init__(self, wsgi_app):
        self.wsgi_app = wsgi_app
        self._lock = threading.Lock()

    def __call__(self, environ, start_response):
        path = environ.get("PATH_INFO", "").rstrip("/")
        if environ.get("REQUEST_METHOD", "GET") in READ_METHODS or path in SLOW_LOOKUPS:
            return self.wsgi_app(environ, start_response)
        with self._lock:
            return self.wsgi_app(environ, start_response)
