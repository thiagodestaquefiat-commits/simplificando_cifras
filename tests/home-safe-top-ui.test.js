const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "application/javascript", ".json": "application/json", ".svg": "image/svg+xml" };
const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  const file = path.resolve(root, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1)));
  if (url.pathname === "/api/auth/config") return response.writeHead(200, { "Content-Type": "application/json" }).end('{"enabled":false}');
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(response);
});

async function enterHome(page) {
  await page.waitForFunction(() => loginGateAuthReady);
  const guest = page.getByRole("button", { name: "Continuar sem login" });
  if (await guest.isVisible()) await guest.click();
  await page.locator('#pane-musicas[data-home-view="home"] .home-playlists').waitFor();
}

async function measure(page) {
  return page.evaluate(() => {
    const selectors = [".topbar-title", ".topbar-search-action", "#user-invitations-button", ".event-notification-badge", ".topbar-account-wrap"];
    const controls = selectors.map(selector => {
      const element = document.querySelector("#topbar-normal " + selector);
      const { x, y, width, height, bottom } = element.getBoundingClientRect();
      const clickable = element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      return { selector, y, bottom, height, clickable };
    });
    return {
      controls,
      headerBottom: document.querySelector("#app-topbar").getBoundingClientRect().bottom,
      heroTop: document.querySelector(".playlist-hero-content").getBoundingClientRect().top,
      nav: document.querySelector("#primary-tabs").getBoundingClientRect().toJSON()
    };
  });
}

async function assertSafe(page, safeTop) {
  const { controls, headerBottom } = await measure(page);
  for (const control of controls) {
    assert.ok(control.y >= safeTop - .1 && control.bottom <= headerBottom + .1, `controle fora da área segura ${safeTop}px: ${JSON.stringify(control)}`);
    assert.ok(control.clickable, `controle encoberto: ${control.selector}`);
  }
}

async function setSafeArea(page, cdp, top) {
  await page.evaluate(() => {
    if (document.getElementById("test-safe-area")) return;
    const probe = document.createElement("div");
    probe.id = "test-safe-area";
    probe.style.cssText = "position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top,0px)";
    document.body.append(probe);
  });
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top, bottom: 30 } });
  await page.waitForFunction(([safeTop, safeBottom]) => {
    const probe = document.querySelector("#test-safe-area"), nav = document.querySelector("#primary-tabs");
    return getComputedStyle(probe).paddingTop === safeTop &&
      getComputedStyle(nav).paddingBottom === safeBottom;
  }, [`${top}px`, "30px"]);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
    const url = `http://127.0.0.1:${server.address().port}/`;
    for (const width of [320, 360, 430, 800]) {
      const context = await browser.newContext({ viewport: { width, height: 680 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      try {
        await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const cdp = await context.newCDPSession(page);
        const addBadge = () => page.evaluate(() => {
          const bell = document.querySelector("#user-invitations-button");
          if (!bell.querySelector(".event-notification-badge")) bell.insertAdjacentHTML("beforeend", '<span class="event-notification-badge">2</span>');
        });
        await page.goto(url);
        await enterHome(page);
        await addBadge();
        await assertSafe(page, 0);
        await setSafeArea(page, cdp, 0);
        const initial = await measure(page);
        for (const top of [8, 16, 24, 32, 44]) {
          await setSafeArea(page, cdp, top);
          await assertSafe(page, top);
          const state = await measure(page);
          assert.deepEqual(state.nav, initial.nav, "a margem superior não altera o rodapé");
          if (top <= 24) assert.equal(state.heroTop, initial.heroTop, "a faixa existente acomoda o ajuste sem mover o cartão");
        }

        await page.evaluate(() => {
          const spacer = document.createElement("div");
          spacer.style.cssText = "width:1px;height:1000px;flex:0 0 auto";
          document.querySelector("#view-main").append(spacer);
          window.scrollTo({ top: 180, behavior: "instant" });
        });
        await page.waitForFunction(() => getComputedStyle(document.querySelector("#view-main")).getPropertyValue("--playlist-collapse").trim() === "1.0000");
        await assertSafe(page, 44);
        if (width === 360) {
          await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
          assert.ok(await page.evaluate(async () => {
            const href = [...document.styleSheets].find(sheet => sheet.href?.includes("topbar-labels.css"))?.href;
            return href && Boolean(await caches.match(href));
          }), "o CSS da versão atual está no cache do PWA");
          await cdp.detach();
          await context.setOffline(true);
          await page.waitForFunction(() => navigator.onLine === false);
          const response = await page.reload({ waitUntil: "domcontentloaded" });
          assert.ok(response?.fromServiceWorker());
          await page.waitForFunction(() => navigator.onLine === false);
          await enterHome(page);
          const offlineCdp = await context.newCDPSession(page);
          await setSafeArea(page, offlineCdp, 44);
          await addBadge();
          await assertSafe(page, 44);
        }
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
    console.log("home-safe-top-ui: OK (320–800px, recortes de 0–44px, rolagem, rodapé intacto e reabertura offline)");
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
