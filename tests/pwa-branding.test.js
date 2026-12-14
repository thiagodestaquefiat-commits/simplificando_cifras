const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const projectRoot = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, "manifest.webmanifest"), "utf8"));
const indexHtml = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const serviceWorker = fs.readFileSync(path.join(projectRoot, "service-worker.js"), "utf8");
const cachedAssets=[...serviceWorker.matchAll(/^\s+"(\.\/[^"]+)"[,]?\s*$/gm)].map(match=>match[1]);
assert.equal(new Set(cachedAssets).size,cachedAssets.length,'O cache offline não pode ter URLs duplicadas');
const requiredIcons = [
  ["assets/icons/roudy-icon-v4-192.png", "192x192", "any"],
  ["assets/icons/roudy-icon-v4-512.png", "512x512", "any"],
  ["assets/icons/roudy-icon-v4-maskable-192.png", "192x192", "maskable"],
  ["assets/icons/roudy-icon-v4-maskable-512.png", "512x512", "maskable"]
];
assert.equal(manifest.icons.length, requiredIcons.length);

for (const [src, sizes, purpose] of requiredIcons) {
  const icon = manifest.icons.find((item) => item.src === src && item.sizes === sizes && item.purpose === purpose);
  assert.ok(icon, `Ícone ${src} (${purpose}) ausente no manifesto`);
  assert.ok(fs.existsSync(path.join(projectRoot, icon.src)), `Arquivo ${icon.src} ausente`);
}
assert.equal(manifest.name, "ROUDY");
assert.equal(manifest.short_name, "ROUDY");
assert.equal(manifest.start_url, ".");
assert.equal(manifest.scope, ".");
assert.equal(manifest.display, "standalone");
assert.equal(manifest.theme_color.toUpperCase(), "#050505");
assert.equal(manifest.background_color.toUpperCase(), "#050505");
assert.match(indexHtml, /rel="manifest" href="manifest\.webmanifest\?v=15"/);
assert.doesNotMatch(indexHtml.slice(0,indexHtml.indexOf('</head>')), /assets\/icons\/icon-(?:48|72|96|128|192|256|512)\.png|["/]icon\.svg/);
assert.match(serviceWorker, /simplificando-cifras-v475-metronome-drag/);
assert.doesNotMatch(serviceWorker, /assets\/icons\/roudy-assistant-headphones\.svg/);
assert.doesNotMatch(indexHtml, /roudy-assistant-headphones\.svg/);
assert.match(serviceWorker, /assets\/empty-medley-disc\.svg/);
assert.match(serviceWorker, /assets\/empty-events-calendar\.svg/);
assert.match(indexHtml, /<title>ROUDY<\/title>/);
assert.match(indexHtml, /apple-mobile-web-app-title" content="ROUDY"/);
assert.match(indexHtml, /Menos papel, menos distração, mais música/);
assert.match(serviceWorker, /event-collaboration-client\.js\?v=\d+/);
assert.match(serviceWorker, /js\/ai\/harmonic-summary-client\.js/);
assert.match(serviceWorker, /js\/editor\/song-editor\.js/);
const songFormatAsset=indexHtml.match(/js\/editor\/song-format\.js\?v=\d+/)?.[0];
assert.ok(songFormatAsset,'formato de música deve carregar com versão explícita');
assert.ok(serviceWorker.includes('./'+songFormatAsset),'cache offline inclui a versão efetivamente carregada');
assert.match(serviceWorker, /js\/editor\/song-format\.js\?v=\d+/);
assert.match(indexHtml, /js\/song-model\.js\?v=\d+/);
assert.match(serviceWorker, /js\/song-model\.js\?v=\d+/);
assert.match(indexHtml, /js\/ai\/harmonic-summary-client\.js\?v=\d+/);
assert.match(serviceWorker, /js\/ai\/harmonic-summary-client\.js\?v=\d+/);
for(const match of indexHtml.matchAll(/(?:src|href)="(js\/[^"\s]+)"/g))assert.ok(serviceWorker.includes('"./'+match[1]+'"'),`Recurso da interface ausente do cache offline: ${match[1]}`);
assert.match(serviceWorker, /js\/song-model\.js/);
assert.match(serviceWorker, /js\/demo-library\.js\?v=5/);
assert.doesNotMatch(serviceWorker, /js\/(?:app-assistant|assistant-[\w-]+)\.js/);
assert.match(serviceWorker, /js\/song-repository\.js\?v=\d+/);
assert.match(serviceWorker, /js\/library-sync\.js\?v=\d+/);
const backupEntry = fs.readFileSync(path.join(projectRoot, "js", "library-backup-data.js"), "utf8");
for (const name of ["import-library", "export-library"]) {
  const asset = backupEntry.match(new RegExp(`js/${name}\\.js\\?v=\\d+`))?.[0];
  assert.ok(asset && serviceWorker.includes('"./' + asset + '"'), `${name} carrega do cache offline`);
  assert.doesNotMatch(indexHtml, new RegExp(`<script[^>]+src="js/${name}\\.js`));
}
const apiConfigAsset = indexHtml.match(/js\/ai\/api-config\.js\?v=\d+/)?.[0];
assert.ok(apiConfigAsset, 'configuração da API versionada');
assert.ok(serviceWorker.includes('./' + apiConfigAsset), 'configuração atual da API incluída no cache');
const tunerAsset = indexHtml.match(/script\.src='(js\/tuner\.js\?v=\d+)'/)?.[1];
assert.ok(tunerAsset && serviceWorker.includes('"./' + tunerAsset + '"'), 'afinador sob demanda continua no cache offline');
assert.doesNotMatch(indexHtml, /<script[^>]+src="js\/tuner\.js/);
for (const script of ["youtube-api", "youtube-song-linker", "youtube-player", "youtube-player-ui", "youtube-ui"]) {
  const asset=indexHtml.match(new RegExp(`js/${script}\\.js\\?v=\\d+`))?.[0];
  assert.ok(asset,`${script}: recurso versionado`);
  assert.ok(serviceWorker.includes('./'+asset),`${script}: versão atual incluída no cache`);
}
assert.doesNotMatch(indexHtml, /js\/spotify-(?:config|auth|api|song-linker|player|player-ui|ui)\.js/);
assert.match(serviceWorker, /js\/stage-preferences\.js\?v=3/);
assert.match(serviceWorker, /js\/stage-offline\.js\?v=2/);
assert.match(serviceWorker, /js\/instruments\/instrument-definitions\.js/);
assert.match(serviceWorker, /js\/instruments\/multi-instrument-chord-library\.js/);
assert.match(serviceWorker, /self\.skipWaiting\(\)/);
assert.match(serviceWorker, /self\.clients\.claim\(\)/);
assert.doesNotMatch(serviceWorker, /\.\/icon\.svg|\.\/assets\/icons\/icon-(?:48|72|96|128|192|256|512)\.png|"\.\/manifest\.webmanifest"/);

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  const relativePath = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  const filePath = path.resolve(projectRoot, relativePath);
  if (!filePath.startsWith(projectRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    response.writeHead(404).end("Not found");
    return;
  }
  const types = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
  response.writeHead(200, { "Content-Type": types[path.extname(filePath)] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(response);
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const executablePath = [
    process.env.BROWSER_EXECUTABLE,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  ].find((candidate) => candidate && fs.existsSync(candidate));
  const browser = await chromium.launch({ headless: true, executablePath });
  const context = await browser.newContext();
  const persistedPlaylists = '[{"id":"preservada","title":"Repertório preservado","musicas":[1,2]}]';
  const persistedFavorites = '[1,2]';
  await context.addInitScript(({ playlists, favorites }) => {
    localStorage.setItem("cifras_setlists_v1", playlists);
    localStorage.setItem("cifras_favoritos_v1", favorites);
    const removeNetlifyDrawer = () => document.querySelector("netlify-drawer")?.remove();
    document.addEventListener("DOMContentLoaded", () => {
      removeNetlifyDrawer();
      new MutationObserver(removeNetlifyDrawer).observe(document.documentElement, { childList: true, subtree: true });
    });
  }, { playlists: persistedPlaylists, favorites: persistedFavorites });
  const page = await context.newPage();
  const errors = [];
  const failedRequests = [];
  page.on("requestfailed", (request) => {
    if (/cdn\.segment\.com|\/\.netlify\/scripts\/cdp/.test(request.url())) return;
    failedRequests.push(`${request.url()}: ${request.failure()?.errorText || "falhou"}`);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    const injectedPreviewResource = process.env.PWA_TEST_URL && message.text().startsWith("Failed to load resource:");
    if (message.type() === "error" && !injectedPreviewResource && !message.text().includes("[app-auth] authentication failed") && !message.text().includes("ERR_INTERNET_DISCONNECTED")) errors.push(message.text());
  });
  await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
  await page.route("**/api/auth/config", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ enabled: false, provider: "local" }) }));

  try {
    const url = process.env.PWA_TEST_URL || `http://127.0.0.1:${server.address().port}/`;
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.getByText("Continuar sem login", {exact:true}).click();
    const initialSongCount=await page.locator('.music-item').count();
    const devtools = await context.newCDPSession(page);
    const appManifest = await devtools.send("Page.getAppManifest");
    assert.deepEqual(appManifest.errors, [], `Manifesto inválido no Chrome DevTools: ${JSON.stringify(appManifest.errors)}`);
    assert.match(appManifest.url, /manifest\.webmanifest\?v=15$/);
    for (const [src] of requiredIcons) {
      const response = await page.request.get(new URL(src, url).href);
      assert.equal(response.status(), 200, `${src} não retornou HTTP 200`);
      assert.match(response.headers()["content-type"], /^image\/png(?:;|$)/, `${src} sem Content-Type image/png`);
    }
    assert.equal(await page.evaluate(() => localStorage.getItem("cifras_setlists_v1")), persistedPlaylists);
    assert.equal(await page.evaluate(() => localStorage.getItem("cifras_favoritos_v1")), persistedFavorites);
    assert.equal(await page.getByRole("button", { name: "Exportar Biblioteca", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Sincronização", exact: true }).count(), 0);
    page.once("dialog", (dialog) => dialog.dismiss());
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.evaluate(() => exportarBiblioteca())
    ]);
    assert.match(download.suggestedFilename(), /^roudy-biblioteca-\d{4}-\d{2}-\d{2}\.json$/);
    const backupJson = await page.evaluate(() => JSON.stringify(libraryExporter.buildExport({
      catalogoPadrao: [],
      ownerId: "guest",
      musicas: [musicas[0]],
      events: [],
      playlists: [],
      medleys: [],
      favoritos: [],
      configuracoes: {}
    })));
    await page.evaluate(() => openAccountModal());
    await page.getByRole("button", { name: /Configurações/ }).click();
    await page.getByRole("button", { name: /Ajuda e Suporte/ }).click();
    await page.getByRole("button", { name: /Backup e dados/ }).click();
    await page.locator('.sync-advanced summary').click();
    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Importar Backup de Perfil", exact: true }).click();
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles({ name: "backup-seguro.json", mimeType: "application/json", buffer: Buffer.from(backupJson) });
    await page.waitForFunction(()=>document.getElementById('toast')?.textContent.includes('Backup importado'));
    assert.equal(await page.locator(".music-item").count(), initialSongCount, "restauração idempotente não duplica as músicas iniciais");
    assert.equal(await page.evaluate(() => localStorage.getItem("cifras_setlists_v1")), persistedPlaylists);
    assert.equal(await page.evaluate(() => localStorage.getItem("cifras_favoritos_v1")), persistedFavorites);
    await page.evaluate(()=>closeModal());
    const serviceWorkerState = await page.evaluate(async () => {
      const registration = await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error('Cache offline não ativou em 20 segundos')),20000))]);
      if (registration.active && registration.active.state !== "activated") {
        await new Promise((resolve) => registration.active.addEventListener("statechange", () => {
          if (registration.active.state === "activated") resolve();
        }));
      }
      return { state: registration.active?.state, scriptURL: registration.active?.scriptURL };
    });
    assert.equal(serviceWorkerState.state, "activated");
    assert.match(serviceWorkerState.scriptURL, /service-worker\.js$/);
    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await page.title(), "ROUDY");
    assert.equal(await page.locator(".music-item").count(), initialSongCount);
    assert.equal(await page.evaluate(() => localStorage.getItem("cifras_setlists_v1")), persistedPlaylists);
    assert.equal(await page.evaluate(() => localStorage.getItem("cifras_favoritos_v1")), persistedFavorites);
    assert.equal(errors.length, 0, [...errors, ...failedRequests].join(" | "));
    console.log("pwa-branding.test.js: OK");
  } finally {
    await context.close();
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
