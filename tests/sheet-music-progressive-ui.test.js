const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const mime = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  const file = path.resolve(root, pathname === "/" ? "index.html" : pathname.slice(1));
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": (mime[path.extname(file)] || "application/octet-stream") + "; charset=utf-8" });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ headless: true, executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/**", route => route.fulfill({ json: { enabled: false, songs: [], events: [] } }));
    await page.route("https://fonts.googleapis.com/**", route => route.fulfill({ body: "", contentType: "text/css" }));
    await page.goto("http://127.0.0.1:" + server.address().port + "/", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => loginGateAuthReady);

    await page.evaluate(async () => {
      continueWithoutLogin();
      const probe = window.pdfProbe = { loads: 0, requests: [], destroyed: 0, cancelled: 0, active: 0, peak: 0, hold: true };
      window.pdfjsLib = {
        GlobalWorkerOptions: {},
        getDocument: () => {
          probe.loads++;
          return {
            destroy: async () => { probe.destroyed++; },
            promise: Promise.resolve({
              numPages: 60,
              getPage: async number => ({
                getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
                render: ({ canvasContext }) => {
                  probe.requests.push(number);
                  probe.peak = Math.max(probe.peak, ++probe.active);
                  let resolve, reject, finished = false;
                  const held = probe.hold || number === probe.holdPage;
                  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
                  const done = cancel => {
                    if (finished) return;
                    finished = true;
                    probe.active--;
                    if (cancel) { probe.cancelled++; reject(new Error("cancelled")); }
                    else { canvasContext.fillRect(10, 10, 10, 10); resolve(); }
                  };
                  if (held) probe.resume = () => { probe.hold = false; done(false); };
                  else setTimeout(() => done(false), 12);
                  return { promise, cancel: () => done(true) };
                }
              })
            })
          };
        }
      };
      const fixture = { ...demoLibrary.testSong(), id: "pdf-render-check", title: "Partitura do teste" };
      fixture.sheetMusic = await sheetMusic.importFile(new File(["%PDF-1.4"], "partitura.pdf", { type: "application/pdf" }));
      musicas = [...musicas, fixture];
      openDetail(fixture.id);
    });
    assert.equal(await page.evaluate(() => pdfProbe.loads), 0, "cifra comum não abre leitor");
    await page.evaluate(() => setSongView("sheet"));
    await page.waitForFunction(() => typeof pdfProbe.resume === "function");
    await page.getByRole("progressbar", { name: "Abrindo partitura" }).waitFor();
    assert.equal(await page.locator(".sheet-music-pdf-page").count(), 0);
    await page.evaluate(() => pdfProbe.resume());
    await page.locator('[data-pdf-page="1"] canvas').waitFor();
    await page.getByRole("progressbar", { name: "Abrindo partitura" }).waitFor({ state: "detached" });
    assert.equal(await page.locator(".sheet-music-page-slot").count(), 60);
    assert.ok(await page.locator(".sheet-music-pdf-page").count() <= 3);
    assert.equal(await page.evaluate(() => pdfProbe.requests.includes(60)), false);
    await page.evaluate(() => transpose(1));
    await page.locator('[data-pdf-page="1"] canvas').waitFor();
    assert.equal(await page.evaluate(() => pdfProbe.requests.filter(i => i === 1).length), 1, "tom não redesenha PDF");

    await page.locator('[data-pdf-page="25"]').evaluate(element => element.scrollIntoView({ block: "center" }));
    await page.locator('[data-pdf-page="25"] canvas').waitFor();
    assert.equal(await page.locator('[data-pdf-page="1"] canvas').count(), 0, "páginas distantes liberam memória");
    assert.ok(await page.locator(".sheet-music-pdf-page").count() <= 3);
    await page.evaluate(() => adjustSheetMusicZoom(1));
    await page.waitForFunction(() => document.querySelectorAll(".sheet-music-pdf-page").length > 0);
    assert.equal(await page.evaluate(() => pdfProbe.loads), 1, "zoom reaproveita o documento");

    await page.evaluate(() => { pdfProbe.holdPage = 45; });
    await page.locator('[data-pdf-page="45"]').evaluate(element => element.scrollIntoView({ block: "center" }));
    await page.waitForFunction(() => pdfProbe.requests.includes(45));
    await page.evaluate(() => setSongPage(0, { animate: false }));
    await page.waitForFunction(() => pdfProbe.destroyed === 1 && pdfProbe.cancelled > 0);
    assert.equal(await page.locator(".sheet-music-pdf-page").count(), 0);
    await page.evaluate(() => setSongView("sheet"));
    await page.locator('[data-pdf-page="1"] canvas').waitFor();
    assert.equal(await page.evaluate(() => pdfProbe.peak), 1);
    assert.deepEqual(errors, []);
    console.log("sheet-music-progressive-ui: OK (primeira página, leitura por rolagem, zoom, cancelamento e reabertura)");
  } finally { await browser?.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
