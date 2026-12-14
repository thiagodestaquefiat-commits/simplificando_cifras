const NAVIGATION_TIMEOUT_MS = 3000;
// MANUTENÇÃO: Cache dos arquivos do PWA: instalação, troca de versão e atendimento offline.
// MANUTENÇÃO: Não é o banco da playlist; mudanças de cache não devem apagar dados pessoais.
// MANUTENÇÃO: Atualize a versão e os recursos necessários quando mudar arquivos carregados pela interface.
const CACHE_NAME = "simplificando-cifras-v1123-recursos-sob-demanda";
const APP_CACHE_PREFIX = "simplificando-cifras-v";
// Compatibility marker: simplificando-cifras-v645-seletor-artes-evento
// Compatibility marker: simplificando-cifras-v630-biblioteca-compacta
// Compatibility marker: simplificando-cifras-v625-catalogo-versoes
// Compatibility marker: simplificando-cifras-v624-sem-texto-privada
// Compatibility marker: simplificando-cifras-v617-compartilhar-musica
// Compatibility marker: simplificando-cifras-v623-playlists-indexeddb
// Compatibility marker: simplificando-cifras-v622-playlists-exclusao-explicita
// Compatibility marker: simplificando-cifras-v621-playlists-na-nuvem
// Compatibility marker: simplificando-cifras-v619-ajustar-cifra-contexto
// Compatibility marker: simplificando-cifras-v618-sheet-key-match
// Compatibility marker: simplificando-cifras-v616-organizar-resumos
// Compatibility marker: simplificando-cifras-v614-search-delete-danger
// Compatibility marker: simplificando-cifras-v588-sheet-key-match
// Compatibility marker: simplificando-cifras-v521-organizar-catalogo
// Compatibility marker: simplificando-cifras-v520-organizar-resumos
// Compatibility marker: simplificando-cifras-v519-organizar-resumos
// Compatibility marker: simplificando-cifras-v516-main-integrada
// Compatibility marker: simplificando-cifras-v515-historico-vocal
// Compatibility marker: simplificando-cifras-v518-evento-salvar-musica
// Compatibility marker: simplificando-cifras-v517-evento-copias-musicas
// Compatibility marker: simplificando-cifras-v513-partituras
// Compatibility marker: simplificando-cifras-v512-playlists-sugestoes
// Compatibility marker: simplificando-cifras-v511-playlists-estilos
// Compatibility marker: simplificando-cifras-v510-sugestoes-encerramento
// Compatibility marker: simplificando-cifras-v510-playlists-home
// Compatibility marker: simplificando-cifras-v509-restaura-ajustes-aprovados
// Compatibility marker: simplificando-cifras-v508-restaura-ajustes-aprovados
// Compatibility marker: simplificando-cifras-v507-thiago-gisele-1013
// Compatibility marker: simplificando-cifras-v506-palco-letra-branca
// Compatibility marker: simplificando-cifras-v505-palco-sem-bordas
// Compatibility marker: simplificando-cifras-v504-restauracao-estudo-evento-palco
// Compatibility marker: simplificando-cifras-v503-palco-bolinhas
// Compatibility marker: simplificando-cifras-v502-tom-lider-corrigido
// Compatibility marker: simplificando-cifras-v501-aba-home
// Compatibility marker: simplificando-cifras-v500-pestana-branca
// Compatibility marker: simplificando-cifras-v499-palco-visualizacao
// Compatibility marker: simplificando-cifras-v498-evento-tom-lider
// Compatibility marker: simplificando-cifras-v497-busca-sem-youtube
// Compatibility marker: simplificando-cifras-v496-gisele-thiago-1013
// Compatibility marker: simplificando-cifras-v495-search-metadata-fallback
// Compatibility marker: simplificando-cifras-v475-metronome-drag
// Compatibility marker: simplificando-cifras-v365-github-integrado
// Compatibility marker: simplificando-cifras-v365-responsivo
// Compatibility marker: simplificando-cifras-v365-desempenho-1010
// Legacy test marker: simplificando-cifras-v348-voz-assistente
// Compatibility marker: simplificando-cifras-v199-tablaturas-detectadas
// Compatibility marker: simplificando-cifras-v325-external-reply-context
// Compatibility marker: simplificando-cifras-v427-voz-direta
// Compatibility marker: simplificando-cifras-v480-temas-cores-1012
const ASSETS = [
  // Preserve as artes editoriais atuais (inclusive o fallback JPEG); variantes antigas
  // continuam no servidor, mas não precisam entrar em todas as instalações do PWA.
  "./assets/search/playlists-editorial-20261202.webp",
  "./assets/search/playlists-editorial-20261202.jpg",
  "./assets/search/musicas-editorial-20261202.webp",
  "./assets/search/musicas-editorial-20261202.jpg",
  "./assets/search/medley-editorial-20261202.webp",
  "./assets/search/medley-editorial-20261202.jpg",
  "./assets/search/eventos-editorial-20261202.webp",
  "./assets/search/eventos-editorial-20261202.jpg",
  "./js/freeze-recorder.js?v=6",
  "./js/song-title-marquee.js?v=2",
  "./js/context-card-reveal.js?v=1",
  "./js/context-card-presentation.js?v=1",
  "./css/event-share-variants.css?v=7",
  "./js/event-detail-refactor.css?v=157",
  "./assets/chat-wallpaper-roudy-revised.svg",
  "./assets/icons/roudy-rd-premium.svg",
  "./assets/chat-wallpaper-roudy-art.svg",
  "./assets/icons/icone-fone-adicionar-polido.svg",
  "./assets/icons/icone-ajuste-vertical.svg",
  "./assets/icons/icone-qrcode-roudy.svg",
  "./assets/icons/icone-teclado-musical.svg",
  "./assets/icons/icone-check-duplo-roudy.svg",
  "./assets/icons/icone-fone-mais.svg",
  "./css/search-menu.css?v=100",
  "./css/stage-mode-reference.css?v=20",
  "./css/song-section-heading.css?v=1",
  "./js/search-menu.js?v=101",
  "./js/list-loading.js?v=10",
  "./js/progressive-list.js?v=1",
  "./assets/search/rd.svg",
  "./assets/search/nota_musical_suave.svg",
  "./assets/search/nota_musical_vermelha_suave.svg",
  "./css/home-playlists.css?v=62",
  "./js/home-playlists.js?v=61",
  "./js/user-playlists.js?v=12",
  "./js/notification-center.js?v=10",
  "./js/playlist-collaboration.js?v=7",
  "./js/personal-playlist-sync.js?v=8",
  "./js/playlist-invites.js?v=9",
  "./js/event-model.js?v=14",
  "./js/event-user-invites.js?v=16",
  "./js/event-collaboration-client.js?v=27",
  "./js/push-notifications.js?v=1",
  "./js/app-auth.js?v=24",
  "./css/qr-stage-light.css?v=3",
  "./js/account-drawer.css?v=18",
  "./js/account-profile.css?v=5",
  "./css/song-reading.css?v=ambient3",
  "./js/ai/ai-harmonic-summary.js?v=21",
  "./css/topbar-labels.css?v=18",
  "./js/youtube-player-ui.js?v=28",
  "./js/smart-scroll.js?v=9",
  "./js/chord-preview.js?v=2",
  "./assets/chord-preview-guitar-v1.wav",
  "./js/scroll-diagnostics.js?v=1",
  "./js/tuner.js?v=6",
  "./js/chord-audio.js?v=2",
  "./css/responsive.css?v=1",
  "./js/medley-repository.js?v=2",
  "./js/song-repository.js?v=23",
  "./css/roudy-forms.css?v=12",
  "./css/light-theme.css?v=1",
  "./js/ai/ai-harmonic-summary.css?v=10",
  "./js/study-metronome.js?v=9",
  "./js/youtube-api.js?v=8",
  "./js/youtube-song-linker.js?v=2",
  "./js/youtube-player.js?v=10",
  "./js/tablature.js?v=4",
  "./js/song-metadata.js?v=4",
  "./js/song-model.js?v=9",
  "./js/song-artwork.js?v=2",
  "./js/sheet-music-entry.js?v=1",
  "./js/sheet-music.js?v=3",
  "./js/editor/song-format.js?v=20",
  "./js/event-repository.js?v=11",
  "./js/closing-suggestions.js?v=6",
  "./index.html",
  "./js/contextual-copy.js?v=10",
  "./js/event-chat-song.css?v=8",
  "./css/roudy-tokens.css?v=1",
  "./js/editor/song-editor.css?v=2",
  "./js/account-tools.css?v=4",
  "./js/account-contribution.css?v=15",
  "./css/editorial-typography.css?v=6",
  "./css/roudy-color-system-preview.css?v=26",
  "./js/medley-editor.css?v=33",
  "./css/login-gate.css?v=23",
  "./js/login-signin.js?v=3",
  "./js/event-scroll-lock.js?v=1",
  "./js/card-bevel.js?v=2",
  "./css/study-song-navigation.css?v=10",
  "./js/storage.js?v=7",
  "./js/demo-library.js?v=5",
  "./js/library-sync.js?v=31",
  "./js/library-sync-policy.js?v=1",
  "./js/library-recovery.js?v=5",
  "./js/event-share.js?v=7",
  "./js/vendor/qrcode.min.js?v=1",
  "./js/profile-username.js?v=4",
  "./js/event-user-invites.css?v=3",
  "./js/event-people-search.css?v=3",
  "./js/event-member-profile.css?v=2",
  "./assets/chat-cables-background.webp",
  "./js/ui-i18n.js?v=17",
  "./js/sync-realtime.js?v=2",
  "./js/band-client.js?v=1",
  "./js/event-chat.js?v=12",
  "./css/bug-report.css?v=3",
  "./js/support-attachment.js?v=3",
  "./js/support-attachment-processing.js?v=1",
  "./assets/support-instruments.svg",
  "./js/account-settings-ui.css?v=2",
  "./js/song-lyrics-typography.css?v=5",
  "./assets/empty-medley-disc.svg",
  "./assets/empty-events-calendar.svg",
  "./assets/keyboard-icon.svg",
  "./js/youtube-ui.js?v=3",
  "./js/library-backup-data.js?v=1",
  // Importação e exportação executam sob demanda, mas continuam no cache offline.
  "./js/export-library.js?v=5",
  "./js/import-library.js?v=4",
  "./js/chord-library.js?v=2",
  "./js/instruments/instrument-definitions.js",
  "./js/instruments/multi-instrument-chord-library.js?v=2",
  "./js/chord-utils.js",
  "./js/navigation-context.js?v=1",
  "./js/stage-preferences.js?v=3",
  "./js/stage-offline.js?v=2",
  "./js/event-offline.js?v=3",
  "./js/study-evidence.js?v=2",
  "./js/study-dedication-preview.js?v=2",
  "./js/study-preparation.js?v=1",
  "./js/context-intelligence.js?v=7",
  "./js/preparation-receipts.js?v=2",
  "./js/context-delivery.js?v=2",
  "./js/context-acknowledgements.js?v=3",
  "./js/context-history.js?v=3",
  "./js/study-metronome.css?v=3",
  "./js/editor/song-editor-history.js",
  "./js/editor/song-editor-validation.js",
  "./js/editor/chord-simplifier.js",
  "./js/editor/song-editor-state.js",
  "./js/editor/song-editor-renderer.js",
  "./js/editor/song-editor.js",
  "./js/ai/api-config.js?v=10",
  "./js/location-autocomplete.js?v=1",
  "./js/ai/harmonic-summary-client.js?v=21",
  "./js/summary-organizer.js?v=6",
  "./js/ai/camera-entry.js?v=1",
  // O código de captura é executado no primeiro toque, mesmo sem rede.
  "./js/ai/camera-capture.js?v=7",
  "./manifest.webmanifest?v=15",
  "./assets/icons/roudy-icon-v4-48.png?v=15",
  "./assets/icons/roudy-rd-premium.svg?v=1",
  "./assets/icons/roudy-icon-v4-192.png",
  "./assets/icons/roudy-icon-v4-512.png",
  "./assets/icons/roudy-icon-v4-maskable-192.png",
  "./assets/icons/roudy-icon-v4-maskable-512.png",
  "./assets/icons/roudy-icon-v4-192.png?v=15",
  "./assets/icons/roudy-icon-v4-512.png?v=15",
  "./assets/icons/roudy-icon-v4-maskable-192.png?v=15",
  "./assets/icons/roudy-icon-v4-maskable-512.png?v=15",
  "./assets/qr-contribuicao.png?v=1",
  "./assets/playlist-hero-background.webp",
  "./css/event-chat-audio.css?v=5",
  "./js/event-chat-audio.js?v=7",
  "./js/profile-cover.js?v=3",
  "./js/song-share.js?v=5",
  "./assets/login/musicians-1.webp",
  "./assets/login/musicians-3.webp",
  "./assets/login/musicians-4.webp",
  "./assets/login/musicians-6.webp",
  "./assets/login/portrait-1.webp",
  "./assets/login/drummer-original.webp",
  "./assets/login/portrait-3.webp",
  "./assets/login/portrait-4.webp",
  "./assets/login/portrait-5.webp",
  "./assets/login/musician-medley.webp",
  "./assets/login/musician-live.webp",
  "./assets/login/musician-piano.webp",
  "./assets/login/musician-bass.webp",
  "./js/event-chat-selection.js?v=4",
  "./js/song-search.js?v=4",
  "./js/android-back.js?v=4",
  "./js/pull-refresh.js?v=5"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(ASSETS);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // A versão anterior ainda pode ter uma aba aberta. Preservar só a última
    // e não apagar caches não gerenciados por este service worker.
    const obsolete = keys.filter(key => key !== CACHE_NAME && key.startsWith(APP_CACHE_PREFIX));
    await Promise.all(obsolete.slice(0, -1).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function cachedAsset(request) {
  return await caches.match(request, { cacheName: CACHE_NAME }) || await caches.match(request);
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) return;
  // Consultas de endereço durante a digitação não pertencem ao cache offline.
  if (requestUrl.pathname === "/api/locations/search") return;
  // These authenticated resources must never enter the offline asset cache,
  // including when a reverse proxy serves the API on the app's own origin.
  if (/^\/api\/collaboration\/(?:me\/cover(?:\/|$)|events\/[^/]+\/messages\/[^/]+\/audio(?:\/|$))/.test(requestUrl.pathname)) return;

  if (event.request.mode === "navigate") {
    // Só a página do app vira a cópia offline; Termos, Privacidade e Excluir conta são páginas à parte.
    const appShell = /^\/(?:index\.html)?$/.test(requestUrl.pathname);
    const network = fetch(event.request).then((response) => {
      if (appShell && response && response.status === 200) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put("./index.html", copy));
      }
      return response;
    });
    // Internet fraca (ex.: Wi-Fi da igreja): espera a rede por pouco tempo e,
    // se houver cópia guardada do app, abre a cópia. A rede continua baixando
    // em segundo plano e atualiza a cópia para a próxima abertura.
    event.respondWith((async () => {
      if (!appShell) return network.catch(() => cachedAsset("./index.html"));
      const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAVIGATION_TIMEOUT_MS));
      const first = await Promise.race([network.catch(() => null), timeout]);
      if (first) return first;
      const cached = await cachedAsset("./index.html");
      if (cached) {
        event.waitUntil(network.catch(() => null));
        return cached;
      }
      return network.catch(() => cachedAsset("./index.html"));
    })());
    return;
  }

  event.respondWith(
    cachedAsset(event.request).then((cached) => {
      return cached || fetch(event.request).then((response) => {
        if (!response || response.status !== 200 || response.type === "opaque") return response;
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return response;
      }).catch(() => Response.error());
    })
  );
});


// ── Notificações push (escalas e convites) ─────────────────────────────────
// MANUTENÇÃO: O contador do ícone fica num cache próprio (fora do prefixo do app), zerado quando o ROUDY abre.
const PUSH_BADGE_CACHE = "roudy-push-badge";
const PUSH_BADGE_URL = "./__roudy-badge-count";

async function pushBadgeCount(change) {
  try {
    const cache = await caches.open(PUSH_BADGE_CACHE);
    const stored = await cache.match(PUSH_BADGE_URL);
    const current = stored ? Number(await stored.text()) || 0 : 0;
    const next = change === "clear" ? 0 : Math.min(99, current + 1);
    await cache.put(PUSH_BADGE_URL, new Response(String(next)));
    if (self.navigator && self.navigator.setAppBadge) {
      if (next) await self.navigator.setAppBadge(next); else await self.navigator.clearAppBadge();
    }
  } catch (_error) { /* contador é opcional */ }
}

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_error) { data = { body: event.data && event.data.text() }; }
  const title = String(data.title || "ROUDY").slice(0, 120);
  const url = typeof data.url === "string" && data.url.startsWith("./") ? data.url : "./";
  // iPhone exige mostrar a notificação sempre que o push chega.
  event.waitUntil(Promise.all([
    self.registration.showNotification(title, {
      body: String(data.body || "Há novidades na sua escala.").slice(0, 240),
      icon: "assets/icons/roudy-icon-v4-192.png",
      badge: "assets/icons/roudy-icon-v4-maskable-192.png",
      tag: data.tag ? String(data.tag).slice(0, 80) : undefined,
      renotify: Boolean(data.tag),
      data: { url }
    }),
    pushBadgeCount("add")
  ]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "./", self.registration.scope).href;
  event.waitUntil((async () => {
    await pushBadgeCount("clear");
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find(client => client.url.startsWith(self.registration.scope));
    if (open) {
      open.postMessage({ type: "roudy-open", url });
      return open.focus();
    }
    return self.clients.openWindow(url);
  })());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "roudy-clear-badge") event.waitUntil(pushBadgeCount("clear"));
});
