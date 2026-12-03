const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const worker = fs.readFileSync(path.join(root, "service-worker.js"), "utf8");
const assistantAsset = /\/(?:js\/(?:app-assistant|assistant-[\w-]+)\.js|assets\/icons\/roudy-assistant-headphones\.svg|api\/assistant\/)/;
const retiredMarkup = /roudyAssistant|assistantVoice|data-assistant-launch|app-assistant-floating|Voz do assistente/;
assert.doesNotMatch(html, retiredMarkup);
assert.doesNotMatch(worker, assistantAsset);
assert.ok(fs.existsSync(path.join(root, "docs/restaurar-assistente-voz.patch")));

const hits = [];
const types = { ".html":"text/html", ".js":"application/javascript", ".css":"text/css", ".svg":"image/svg+xml", ".webp":"image/webp", ".png":"image/png", ".wav":"audio/wav", ".webmanifest":"application/manifest+json" };
const server = http.createServer((request, response) => {
  const origin = "http://127.0.0.1:" + server.address().port;
  const url = new URL(request.url, origin);
  if (assistantAsset.test(url.pathname)) hits.push(url.pathname);
  if (url.pathname.startsWith("/api/")) {
    return response.writeHead(200, { "Content-Type":"application/json" }).end('{"enabled":false,"provider":"local"}');
  }
  const relative = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  if (!/^(?:[a-z-]+\.(?:html|js|webmanifest)|(?:assets|js|css)\/[\w.\/-]+)$/.test(relative)
    || relative.split("/").some(piece => piece.startsWith("."))) return response.writeHead(404).end();
  const file = path.resolve(root, relative);
  if (!fs.statSync(file, { throwIfNoEntry:false })?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type":types[path.extname(file)] || "application/octet-stream", "Cache-Control":"no-store" });
  if (relative === "index.html") return response.end(html.replace(/(<meta name="sc-api-base-url" content=")[^"]+/, "$1" + origin));
  fs.createReadStream(file).pipe(response);
});

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ headless:true, executablePath:"C:/Program Files/Google/Chrome/Application/chrome.exe" });
    const context = await browser.newContext({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    await context.addInitScript(() => {
      // Antecipar os callbacks ociosos do app expõe qualquer vestígio de auto-carregamento.
      window.requestIdleCallback = cb => setTimeout(() => cb({timeRemaining:()=>30,didTimeout:false}), 0);
      window.cancelIdleCallback = clearTimeout;
      window.auditVoiceSessions = 0;
      window.SpeechRecognition = window.webkitSpeechRecognition = class {
        start() { window.auditVoiceSessions++; window.auditVoiceRecognition = this; this.onstart?.(); }
        stop() { this.onend?.(); }
      };
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("http://127.0.0.1:" + server.address().port + "/", { waitUntil:"load" });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, {timeout:20000});
    await page.getByRole("button",{name:"Continuar sem login"}).click();
    assert.equal(await page.evaluate(() => !!window.roudyAssistant || !!window.assistantVoice), false);
    const cacheUrls = await page.evaluate(async () => {
      const keys = await caches.keys();
      return (await Promise.all(keys.map(async key => (await (await caches.open(key)).keys()).map(request=>request.url)))).flat();
    });
    assert.ok(cacheUrls.length > 100);
    assert.ok(!cacheUrls.some(url => assistantAsset.test(url)));
    assert.deepEqual(hits, [], "nem a tela nem a instalação pediram os arquivos arquivados");
    assert.equal(await page.evaluate(() => window.auditVoiceSessions), 0);
    await page.evaluate(() => openAccountModal());
    await page.locator("#account-drawer-layer.is-open").waitFor();
    await page.evaluate(() => {
      openAccountDrawerAppearanceSettings();
      openAppearanceSettings();
    });
    assert.equal(await page.getByText("Voz do assistente",{exact:true}).count(),0);
    await page.evaluate(() => { closeAccountDrawer();closeModal();openPrimarySearchTab();roudySearchMenu.activate(); });
    await page.locator("#account-drawer-layer.is-open").waitFor({state:"detached"});
    await page.locator("#roudy-search-voice").tap();
    assert.equal(await page.evaluate(() => window.auditVoiceSessions), 1, "a Busca por voz continua disponível");
    await page.evaluate(() => {
      const rec = window.auditVoiceRecognition;
      rec.onresult({results:[[{transcript:"Música de teste da busca"}]]});
      rec.stop();
    });
    assert.equal(await page.locator("#roudy-search-input").inputValue(), "Música de teste da busca");
    assert.deepEqual(hits, []);
    assert.deepEqual(errors, []);
    console.log("assistant-retired-ui: OK (sem interface, scripts ou cache; Busca por voz preservada)");
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1});
