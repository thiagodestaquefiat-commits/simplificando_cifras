const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { startStaticApp } = require("./support/static-app-server");

(async () => {
  const app = await startStaticApp();
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const navigate = suffix => page.goto(app.url + suffix, { waitUntil: "domcontentloaded" });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    await navigate("");
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);

    const paths = [
      "js/support-attachment-processing.js?v=1", "js/sheet-music.js?v=3",
      "js/freeze-recorder.js?v=6", "js/event-chat-audio.js?v=7"
    ];
    assert.deepEqual(await page.evaluate(async urls => {
      const key = (await caches.keys()).find(name => name.endsWith("recursos-sob-demanda"));
      const cache = await caches.open(key);
      return Promise.all(urls.map(async url => !!(await cache.match(url))));
    }, paths), [true, true, true, true], "all deferred scripts remain available in the installed PWA");
    const optionalGlobals = () => page.evaluate(() => ["supportAttachmentProcessing", "sheetMusicReader", "roudyFreezeRecorder", "eventChatAudio", "songReports"].map(name => !!window[name]));
    assert.deepEqual(await optionalGlobals(), [false, false, false, false, false]);
    assert.equal(await page.evaluate(() => document.querySelector('script[src*="song-reports"]')), null);

    await navigate("?diagnostico=1");
    assert.equal(await page.evaluate(() => !!roudyFreezeRecorder.active), true);
    await navigate("");
    assert.equal(await page.evaluate(() => !!roudyFreezeRecorder.active), true, "opt-in survives reload");
    await page.evaluate(() => localStorage.setItem("roudy_diagnostico_log", "[]"));
    await navigate("?diagnostico=0");
    assert.deepEqual(await page.evaluate(() => [
      localStorage.getItem("roudy_diagnostico"), localStorage.getItem("roudy_diagnostico_log")
    ]), [null, null]);

    await context.setOffline(true);
    await navigate("");
    await page.waitForFunction(() => loginGateAuthReady);
    assert.deepEqual(await optionalGlobals(), [false, false, false, false, false]);
    await page.evaluate(() => {
      continueWithoutLogin();
      const song = { ...demoLibrary.testSong(), id: "on-demand-score", sheetMusic: { format: "musicxml", name: "Ensaio.musicxml", data: "<score-partwise />" } };
      musicas = [...musicas, song];
      openDetail(song.id);
    });
    assert.equal(await page.evaluate(() => !!window.sheetMusicReader), false, "even a song with a score opens without the reader");
    await page.evaluate(() => {
      const input = document.getElementById("sheet-music-input");
      input.click = () => { window.scorePickerOpened = true; };
      openSheetMusicPicker();
    });
    assert.equal(await page.evaluate(() => window.scorePickerOpened && !window.sheetMusicReader), true);
    // Stub only the third-party renderer; the product reader and file storage are real.
    await page.evaluate(() => {
      window.opensheetmusicdisplay = { OpenSheetMusicDisplay: class {
        constructor(element) { this.element = element; }
        async load(xml) { this.xml = xml; }
        render() { this.element.textContent = this.xml; }
      } };
      setSongView("sheet");
      // A repaint before the script returns must not cancel the new MusicXML.
      renderDetail();
    });
    await page.locator("#sheet-music-paper .sheet-music-canvas").filter({ hasText: "score-partwise" }).waitFor();
    assert.equal(await page.evaluate(async () => {
      const pdf = await sheetMusic.importFile(new File(["%PDF-1.4"], "offline.pdf", { type: "application/pdf" }));
      await sheetMusic.discard(pdf);
      return pdf.format;
    }), "pdf");

    await page.evaluate(() => {
      closeDetail();
      window.appAuth = { ...appAuth, getState: () => ({ authenticated: true, user: { id: "offline-fixture" } }) };
      openAccountDrawerHelpSupport();
    });
    await page.getByRole("button", { name: /Relatar bugs/ }).click();
    assert.equal(await page.evaluate(() => !!window.supportAttachmentProcessing), false);
    await page.locator("#bug-image").setInputFiles({
      name: "teste.png", mimeType: "image/png",
      buffer: Buffer.from(await page.evaluate(() => document.createElement("canvas").toDataURL("image/png").split(",")[1]), "base64")
    });
    await page.locator(".support-attachment-preview").waitFor({ state: "visible" });

    assert.equal(await page.evaluate(() => !!window.eventChatAudio), false);
    await page.evaluate(async () => {
      closeAccountDrawer();
      const event = eventModel.create({ id: "offline-chat", title: "Ensaio" });
      setlists = [event];
      currentSdId = event.id;
      await openEventChat();
    });
    await page.getByRole("button", { name: "Gravar áudio" }).waitFor();
    assert.equal(await page.locator(".event-chat-mic").count(), 1);
    await page.evaluate(() => openEventChat());
    assert.equal(await page.locator(".event-chat-mic").count(), 1, "reopening does not attach another microphone");
    assert.deepEqual(errors, []);

    const chatContext = await browser.newContext({ serviceWorkers: "block" });
    const chatPage = await chatContext.newPage();
    await chatContext.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    let audioRequests = 0;
    await chatPage.route("**/js/event-chat-audio.js?*", route => ++audioRequests === 1 ? route.abort() : route.continue());
    await chatPage.goto(app.url, { waitUntil: "domcontentloaded" });
    await chatPage.waitForFunction(() => loginGateAuthReady);
    await chatPage.evaluate(() => {
      continueWithoutLogin();
      const event = eventModel.create({ id: "fallback-chat", title: "Ensaio" });
      setlists = [event];
      currentSdId = event.id;
      return openEventChat();
    });
    assert.equal(await chatPage.locator("#event-chat-input").isVisible(), true, "text chat survives a failed audio load");
    assert.equal(await chatPage.locator(".event-chat-mic").count(), 0);
    await chatPage.evaluate(() => { closeEventChat(); return openEventChat(); });
    await chatPage.getByRole("button", { name: "Gravar áudio" }).waitFor();
    assert.equal(audioRequests, 2);
    console.log("optional-features-on-demand-ui: OK (cold start, opt-in, real PWA offline and first use)");
  } finally {
    await browser?.close();
    await app.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
