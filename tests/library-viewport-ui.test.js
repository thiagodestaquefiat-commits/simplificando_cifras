const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "application/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  if (pathname === "/api/auth/config") return response.writeHead(200, { "Content-Type": "application/json" }).end('{"enabled":false}');
  const file = path.resolve(root, pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1)));
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(response);
});

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
    const context = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const enterLibrary = async () => {
      await page.waitForFunction(() => loginGateAuthReady);
      const guest = page.getByRole("button", { name: "Continuar sem login" });
      if (await guest.isVisible()) await guest.click();
      await page.evaluate(() => homePlaylists.openLibrary());
      await page.locator("#playlist-library-title").waitFor();
    };
    const assertFits = async (width) => {
      const layout = await page.evaluate(() => ({
        viewport: innerWidth,
        body: document.body.scrollWidth,
        root: document.documentElement.scrollWidth,
        header: document.querySelector("#app-topbar").scrollWidth,
        headerClient: document.querySelector("#app-topbar").clientWidth,
      }));
      assert.equal(layout.viewport, width);
      assert.ok(layout.body <= width && layout.root <= width, `biblioteca em ${width}px: ${JSON.stringify(layout)}`);
      if (width <= 440) assert.equal(layout.header, layout.headerClient, "o cabeçalho até a borda não vaza para os lados");
    };

    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await enterLibrary();
    for (const width of [320, 321, 360, 390, 430, 440, 768, 1024, 1366]) {
      await page.setViewportSize({ width, height: 640 });
      await assertFits(width);
    }
    await page.setViewportSize({ width: 320, height: 640 });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const saved = await page.evaluate(() => {
      const song = songModel.create({ id: "biblioteca-320-offline", title: "Cifra salva para o ensaio", key: "C", blocos: [{ l: "Verso salvo neste dispositivo", c: "C G" }] });
      return commitSongs([...musicas, song], { sync: false });
    });
    assert.equal(saved, true);
    await context.setOffline(true);
    const response = await page.reload({ waitUntil: "domcontentloaded" });
    assert.ok(response?.fromServiceWorker(), "o PWA carregou do cache com a rede desativada");
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    await enterLibrary();
    await assertFits(320);
    await page.getByText("Cifra salva para o ensaio", { exact: true }).click();
    assert.equal(await page.locator("#detail-title").textContent(), "Cifra salva para o ensaio");
    assert.match(await page.locator("#detail-content").innerText(), /Verso salvo neste dispositivo/i);
    assert.deepEqual(errors, []);
    console.log("library-viewport-ui: OK (320–1366px, reabertura real do PWA e leitura de cifra offline em 320px)");
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
