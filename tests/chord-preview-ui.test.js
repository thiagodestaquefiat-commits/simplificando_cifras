const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const types = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wav": "audio/wav" };
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  if (pathname !== "/" && !/^\/(?:js|css|assets)\//.test(pathname)) return response.writeHead(404).end();
  const file = path.resolve(root, pathname === "/" ? "index.html" : pathname.slice(1));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": (types[path.extname(file)] || "application/octet-stream") + "; charset=utf-8" });
  fs.createReadStream(file).pipe(response);
});

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ headless: true, executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
    const page = await context.newPage();
    const pageErrors = []; page.on("pageerror", error => pageErrors.push(error.message));
    await page.route("**/api/**", route => route.fulfill({ json: { enabled: false } }));
    await page.route("https://fonts.googleapis.com/**", route => route.fulfill({ contentType: "text/css", body: "" }));
    await page.addInitScript(() => {
      const Native = window.AudioContext;
      window.previewAudio = [];
      window.previewSamples = [];
      window.AudioContext = class extends Native {
        constructor() {
          super();
          const analyser = this.createAnalyser();
          this.previewAnalyser = analyser;
          window.previewAudio.push(analyser);
        }
        createGain() {
          const node = super.createGain(), connect = node.connect.bind(node);
          node.connect = (destination, ...rest) => {
            if (destination === this.destination) connect(this.previewAnalyser);
            return connect(destination, ...rest);
          };
          return node;
        }
        createBufferSource() {
          const node = super.createBufferSource(), start = node.start.bind(node);
          node.start = (time, offset, duration) => { window.previewSamples.push({ offset, duration }); return start(time, offset, duration); };
          return node;
        }
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Continuar sem login" }).click();
    await page.evaluate(() => {
      const song = { id: "chord-audio-ui", title: "Teste de acordes", key: "C", blocos: [{ l: "Intro", c: "C G Am F" }] };
      musicas = songRepository.addOrReuse(musicas, song).songs;
      openDetail(song.id);
    });
    const c = page.locator('.chord-preview-play[data-chord-preview="C"]');
    const g = page.locator('.chord-preview-play[data-chord-preview="G"]');
    assert.equal(await c.isVisible(), true);
    assert.equal(await c.getAttribute("aria-label"), "Selecionar e ouvir acorde C");
    assert.equal(await c.locator("svg").count(), 1, "o próprio diagrama recebe o toque");
    const geometry = await c.boundingBox();
    assert.ok(geometry.width >= 44 && geometry.height >= 44, "área de toque de pelo menos 44 px");
    assert.equal(await page.evaluate(() => window.previewAudio.length), 0);
    await c.tap();
    await page.waitForFunction(() => {
      const analyser = previewAudio[0];
      if (!analyser) return false;
      const data = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(data);
      return data.some(value => Math.abs(value) > 0.001);
    });
    const sampleStarts = await page.evaluate(() => previewSamples.slice());
    assert.ok(sampleStarts.length > 0, "áudio gravado, não o sintetizador de reserva");
    const pauseC = page.getByRole("button", { name: "Pausar acorde C", exact: true });
    assert.equal(await pauseC.isVisible(), true);
    assert.equal(await pauseC.getAttribute("aria-pressed"), "true", "diagrama selecionado durante a reprodução");
    await pauseC.tap();
    await page.getByRole("button", { name: "Selecionar e ouvir acorde C", exact: true }).waitFor();
    await context.setOffline(true);
    await c.tap();
    await pauseC.waitFor();
    assert.deepEqual(await page.evaluate(() => previewSamples.slice(-previewSamples.length / 2)), sampleStarts, "novo toque reinicia sem rede");
    await g.tap();
    await page.getByRole("button", { name: "Pausar acorde G", exact: true }).waitFor();
    assert.equal(await c.evaluate(node => node.classList.contains("is-playing")), false);
    assert.equal(await g.evaluate(node => node.classList.contains("is-playing")), true);
    assert.equal(await page.evaluate(() => window.previewAudio.length), 1);
    await page.getByRole("button", { name:"Silenciar áudio dos acordes" }).tap();
    const unmute = page.getByRole("button", { name:"Ativar áudio dos acordes" });
    await unmute.waitFor({timeout:3000});
    assert.equal(await g.evaluate(node => node.classList.contains("is-playing")), false, "silenciar interrompe o som");
    const samplesBeforeMute = await page.evaluate(() => previewSamples.length);
    await c.tap();
    assert.equal(await c.getAttribute("aria-pressed"), "true", "diagrama pode ser selecionado mesmo sem som");
    assert.equal(await page.evaluate(() => previewSamples.length), samplesBeforeMute, "toque silenciado não reproduz áudio");
    await unmute.tap();
    await page.getByRole("button", { name:"Silenciar áudio dos acordes" }).waitFor({timeout:3000});
    await page.evaluate(() => setInstrument("keyboard"));
    await page.locator('[data-renderer="keyboard"]').first().getByRole("button", { name: /Selecionar e ouvir acorde/ }).tap();
    await page.waitForFunction(() => !!document.querySelector(".keyboard-card .is-playing"));
    await page.evaluate(() => closeDetail());
    assert.equal(await page.locator(".chord-preview-play.is-playing").count(), 0);
    assert.deepEqual(pageErrors, []);
    console.log("chord-preview-ui: OK (áudio gravado, pausa, reinício, troca offline e teclado)");
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
