# MANUTENÇÃO: Application Factory do Flask: configura extensões e registra os Blueprints por domínio.
# MANUTENÇÃO: Rotas, serviços e modelos ficam separados; segredos vêm da configuração, não da interface.
# MANUTENÇÃO: Migrações de esquema devem preservar os dados existentes.
from __future__ import annotations

import uuid
import re

from flask import Flask, g, jsonify
from flask_cors import CORS
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address

from .config import Config
from .database import db, ensure_additive_collaboration_columns
from .errors import register_error_handlers


limiter = Limiter(key_func=get_remote_address, default_limits=[])


def create_app(config_object: type[Config] | Config = Config) -> Flask:
    app = Flask(__name__)
    from .routes.bug_reports import SupportMemoryRequest
    app.request_class = SupportMemoryRequest
    app.config.from_object(config_object)

    from .services.write_queue import SerializedWrites
    app.wsgi_app = SerializedWrites(app.wsgi_app)
    db.init_app(app)

    limiter.init_app(app)
    from .services.location_provider import GeoapifyLocationProvider
    from .services.supabase_auth import SupabaseAuthProvider
    from .services.music_sources import AuthorizedMusicSourceRegistry
    from .services.youtube_provider import YouTubeProvider
    app.extensions["location_provider"] = GeoapifyLocationProvider(
        api_key=app.config.get("GEOAPIFY_API_KEY", ""),
        timeout_seconds=app.config.get("LOCATION_TIMEOUT_SECONDS", 6),
        cache_ttl_seconds=app.config.get("LOCATION_CACHE_TTL_SECONDS", 600),
    )
    app.extensions["supabase_auth"] = SupabaseAuthProvider(
        url=app.config.get("SUPABASE_URL", ""),
        anon_key=app.config.get("SUPABASE_ANON_KEY", ""),
        timeout_seconds=app.config.get("SUPABASE_AUTH_TIMEOUT_SECONDS", 6),
    )
    app.extensions["youtube_provider"] = YouTubeProvider(
        api_key=app.config.get("YOUTUBE_API_KEY", ""),
        timeout_seconds=app.config.get("YOUTUBE_TIMEOUT_SECONDS", 8),
        cache_ttl_seconds=app.config.get("YOUTUBE_CACHE_TTL_SECONDS", 86_400),
    )
    # Reuse the online source already used by the acquisition pipeline.
    from .services.cifraclub_provider import CifraClubMusicSourceProvider
    music_providers = [CifraClubMusicSourceProvider(scraper_api_key=app.config.get("SCRAPER_API_KEY", ""))] if app.config.get("SCRAPER_ENABLED", True) else []
    app.extensions["music_source_registry"] = AuthorizedMusicSourceRegistry(
        music_providers,
        min_score=app.config.get("MUSIC_SOURCE_MIN_SCORE", 0.62),
        max_results=app.config.get("MUSIC_SOURCE_MAX_RESULTS", 8),
        max_content_chars=app.config.get("MAX_TEXT_LENGTH", 50_000),
    )
    CORS(
        app,
        resources={r"/api/*": {"origins": [*app.config["CORS_ALLOWED_ORIGINS"], re.compile(r"https://deploy-preview-\d+--simplificandocifras\.netlify\.app")]}},
        methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Request-ID"],
        expose_headers=["X-Request-ID"],
        supports_credentials=False,
        max_age=600,
    )

    @app.before_request
    def assign_request_id() -> None:
        g.request_id = str(uuid.uuid4())

    @app.after_request
    def include_request_id(response):
        response.headers["X-Request-ID"] = g.get("request_id", "")
        response.headers["X-Content-Type-Options"] = "nosniff"
        if "Cache-Control" not in response.headers:
            response.headers["Cache-Control"] = "no-store"
        return response

    # Diagnóstico da Busca por IA: mostra no log de inicialização se o scraper tem chave
    # (sem expor o valor). Sem SCRAPER_API_KEY o Cifra Club costuma bloquear o IP do Railway.
    app.logger.warning("scraper_api_configured=%s", bool(app.config.get("SCRAPER_API_KEY")))

    @app.get("/health")
    def health():
        from .services.search_diagnostics import recent, successes
        return jsonify({"status": "ok", "scraperApiConfigured": bool(app.config.get("SCRAPER_API_KEY")),
                        "deepseekConfigured": bool(app.config.get("DEEPSEEK_API_KEY")), "push": True,
                        "searchFailures": recent(), "searchSuccesses": successes(),
                        "appVersion": "v169-resumo-por-voltas"})

    from .routes.events import blueprint as events_blueprint
    from .routes.locations import blueprint as locations_blueprint
    from .routes.auth import blueprint as auth_blueprint
    from .routes.bands import blueprint as bands_blueprint
    from .routes.music_sources import blueprint as music_sources_blueprint
    from .routes.library import blueprint as library_blueprint
    from .routes.youtube import blueprint as youtube_blueprint
    from .routes.shared_songs import blueprint as shared_songs_blueprint
    from .routes.event_shares import blueprint as event_shares_blueprint
    from .routes.shared_playlists import blueprint as shared_playlists_blueprint
    from .routes.playlist_collaboration import blueprint as playlist_collaboration_blueprint
    from .routes.personal_playlists import blueprint as personal_playlists_blueprint
    from .routes.profile_cover import blueprint as profile_cover_blueprint
    from .routes.event_audio import blueprint as event_audio_blueprint
    from .routes.bug_reports import blueprint as bug_reports_blueprint
    from .routes.account import blueprint as account_blueprint
    from .routes.closing_themes import blueprint as closing_themes_blueprint
    from .routes.push import blueprint as push_blueprint
    from .routes.resumo_harmonico import blueprint

    app.register_blueprint(blueprint)
    app.register_blueprint(closing_themes_blueprint)
    app.register_blueprint(events_blueprint)
    app.register_blueprint(account_blueprint)
    app.register_blueprint(locations_blueprint)
    app.register_blueprint(auth_blueprint)
    app.register_blueprint(bands_blueprint)
    app.register_blueprint(music_sources_blueprint)
    app.register_blueprint(library_blueprint)
    app.register_blueprint(youtube_blueprint)
    app.register_blueprint(shared_songs_blueprint)
    app.register_blueprint(event_shares_blueprint)
    app.register_blueprint(shared_playlists_blueprint)
    app.register_blueprint(playlist_collaboration_blueprint)
    app.register_blueprint(personal_playlists_blueprint)
    app.register_blueprint(profile_cover_blueprint)
    app.register_blueprint(event_audio_blueprint)
    app.register_blueprint(bug_reports_blueprint)
    app.register_blueprint(push_blueprint)
    with app.app_context():
        from .services.song_metadata_migration import register_maintenance, start_background_repair
        # Cria tabelas ausentes e aplica somente extensões aditivas conhecidas.
        db.create_all()
        ensure_additive_collaboration_columns()
    register_maintenance(app)
    start_background_repair(app)
    register_error_handlers(app)
    return app
