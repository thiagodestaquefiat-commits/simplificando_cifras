const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const worker = fs.readFileSync(path.join(root, "service-worker.js"), "utf8");
const cacheName = worker.match(/const CACHE_NAME = "([^"]+)"/)[1];
const entries = [...worker.matchAll(/^  "(\.\/[^"]+)"[,\s]*$/gm)].map(match => match[1]);
const previousName = "simplificando-cifras-v947-fixture";
const obsoleteName = "simplificando-cifras-v946-fixture";
const types = { ".html":"text/html", ".js":"application/javascript", ".css":"text/css", ".svg":"image/svg+xml",
  ".png":"image/png", ".webp":"image/webp", ".wav":"audio/wav", ".webmanifest":"application/manifest+json" };

assert.equal(new Set(entries).size, entries.length, "cache sem entradas idênticas");
for (const match of html.matchAll(/\/assets\/login\/[^\s)"']+\.webp/g)) assert.ok(entries.includes("." + match[0]));
assert.ok(!entries.some(entry => entry.startsWith("./assets/login/") && entry.endsWith(".png")));
assert.ok(entries.every(entry => fs.existsSync(path.resolve(root, entry.split("?")[0]))), "arquivos do cache existem");
const body = entry => fs.statSync(path.resolve(root, entry.split("?")[0])).size;
assert.ok(entries.filter(entry => entry.startsWith("./assets/login/")).reduce((total, entry) => total + body(entry), 0) < 500_000);
assert.ok(!entries.some(entry => /^\.\/assets\/search\/(?:musicas|eventos|playlists|medley)(?:-album)?\.(?:svg|webp)(?:\?|$)/.test(entry)), "variantes antigas não entram no cache inicial");
for (const card of ["musicas", "eventos", "playlists", "medley"]) {
  for (const format of ["webp", "jpg"]) assert.ok(entries.includes(`./assets/search/${card}-editorial-20261202.${format}`), "artes atuais e alternativas disponíveis offline");
}
const optimizedBackgrounds = ["chat-cables-background", "playlist-hero-background"];
for (const image of optimizedBackgrounds) {
  const optimized = `./assets/${image}.webp`, original = `./assets/${image}.png`;
  assert.ok(entries.includes(optimized) && !entries.includes(original), "pré-carrega apenas a versão leve");
  assert.ok(body(optimized) < body(original));
}

const server = http.createServer((request, response) => {
  const origin = "http://127.0.0.1:" + server.address().port;
  const url = new URL(request.url, origin);
  if (url.pathname === "/seed") return response.writeHead(200, { "Content-Type":"text/html" }).end("<title>Dados de teste</title>");
  if (url.pathname === "/api/auth/config") return response.writeHead(200, { "Content-Type":"application/json" }).end('{"enabled":false,"provider":"local"}');
  const relative = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  if (!/^(?:[a-z-]+\.(?:html|js|webmanifest)|(?:assets|js|css)\/[a-zA-Z0-9_.\/-]+)$/.test(relative)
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
    // Determinista: sem preaquecer abas, para verificar que navegação e digitação ainda funcionam sob demanda.
    await context.addInitScript(() => { window.requestIdleCallback = undefined; });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const base = "http://127.0.0.1:" + server.address().port;
    await page.goto(base + "/seed");
    await page.evaluate(async ({previousName,obsoleteName}) => {
      const saved = { id:"pwa-preserve-song", title:"Música salva antes da atualização", key:"G", blocos:[{l:"Intro",c:"G D"}] };
      localStorage.setItem("sc_songs_v1", JSON.stringify([saved]));
      localStorage.setItem("sc_personal_song_caches_v1", JSON.stringify({ "audit-owner":[saved] }));
      await caches.open(obsoleteName);
      await (await caches.open(previousName)).put("/js/storage.js?v=5", new Response("// Versão anterior", {headers:{"Content-Type":"application/javascript"}}));
      await caches.open("fixture-unrelated-cache");
    }, {previousName,obsoleteName});
    await page.goto(base + "/", {waitUntil:"domcontentloaded"});
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, {timeout:25000});
    assert.deepEqual((await page.evaluate(() => caches.keys())).sort(), [cacheName,previousName,"fixture-unrelated-cache"].sort());
    await page.getByRole("button",{name:"Continuar sem login"}).click();

    const mounted = await page.evaluate(() => {
      const sample = demoLibrary.testSong();
      const first = { ...sample, id:"audit-long", title:"Teste de cifra grande",
        fullChordSheet:{...sample.fullChordSheet,sections:[],content:sample.fullChordSheet.content.repeat(9)} };
      musicas = [...musicas, first, ...Array.from({length:120},(_,index)=>({...sample,id:"audit-"+index,title:"Teste auditivo "+String(index).padStart(3,"0")}))];
      openDetail(first.id);
      return [...document.querySelectorAll(".song-page[data-mounted]")].map(page=>Number(page.dataset.pageIndex));
    });
    assert.deepEqual(mounted, [0], "primeira abertura monta apenas a página visível");
    await page.evaluate(() => setSongPage(1,{animate:false}));
    assert.ok(await page.locator(".song-page-summary[aria-hidden=false] .chord-line").count());
    await page.evaluate(() => setSongPage(2,{animate:false}));
    assert.ok(await page.locator(".song-page-lyrics[aria-hidden=false] .song-lyrics-verse").count());
    await page.evaluate(() => setSongPage(3,{animate:false}));
    assert.equal(await page.getByRole("button",{name:"Adicionar partitura"}).isVisible(), true);
    await page.evaluate(() => {setSongPage(0,{animate:false});transpose(1);});
    assert.deepEqual(await page.locator(".song-page[data-mounted]").evaluateAll(pages=>pages.map(page=>page.dataset.pageIndex)), ["0"]);

    const initial = await page.evaluate(() => {closeDetail();homePlaylists.openLibrary();return document.querySelectorAll("#lista-musicas .music-swipe").length;});
    assert.ok(initial > 0 && initial < 40, "biblioteca abre só com o primeiro lote");
    for (let i=0;i<8;i++) {
      const marker = page.locator("#lista-musicas > span[aria-hidden=true]");
      if (!(await marker.count())) break;
      const before = await page.locator("#lista-musicas .music-swipe").count();
      await marker.evaluate(node=>node.scrollIntoView({block:"end"}));
      await page.waitForFunction(before=>document.querySelectorAll("#lista-musicas .music-swipe").length>before,before);
    }
    assert.equal(await page.locator('#lista-musicas [data-song-id="audit-119"]').count(), 1);
    const searchInitial = await page.evaluate(() => {roudySearchMenu.open();roudySearchMenu.activate();return document.querySelectorAll(".roudy-search-song-row").length;});
    assert.ok(searchInitial > 0 && searchInitial < 40, "busca começa em lote");
    await page.locator("#roudy-search-input").fill("Teste auditivo 119");
    await page.getByRole("button",{name:/Teste auditivo 119/}).first().waitFor();
    await page.evaluate(() => roudySearchMenu.close());
    assert.equal(await page.evaluate(() => storage.get("sc_personal_song_caches_v1",{})["audit-owner"][0].id), "pwa-preserve-song");

    await context.setOffline(true);
    assert.match(await page.evaluate(() => fetch("/js/storage.js?v=5").then(response=>response.text())), /Versão anterior/);
    await page.reload({ waitUntil:"domcontentloaded" });
    await page.waitForFunction(() => typeof homePlaylists?.openLibrary === "function");
    await page.getByRole("button",{name:"Continuar sem login"}).click();
    await page.evaluate(() => openPrimarySearchTab());
    const art = page.locator(".roudy-search-shortcut-graphic");
    assert.equal(await art.count(), 4);
    for (const card of await art.all()) {
      assert.equal(await card.getAttribute("loading"), "lazy");
      await card.scrollIntoViewIfNeeded();
      const dimensions = await card.evaluate(async image => { await image.decode(); return [image.naturalWidth, image.naturalHeight]; });
      assert.ok(dimensions.every(value => value > 0), "a arte atual aparece na primeira visita à Busca já offline");
    }
    assert.deepEqual(await page.evaluate(async images => Promise.all(images.map(async image => {
      const source = new Image();
      source.src = `/assets/${image}.webp`;
      await source.decode();
      return [source.naturalWidth, source.naturalHeight];
    })), optimizedBackgrounds), [[1644, 3750], [941, 1672]], "fundos mantêm suas dimensões e abrem sem rede");
    assert.match(await page.evaluate(() => eventChatBackgroundImage("pattern")), /chat-cables-background\.webp/);
    await page.evaluate(() => roudySearchMenu.close());
    assert.equal(await page.evaluate(() => musicas.some(song=>song.id==="pwa-preserve-song")), true);
    assert.equal(await page.evaluate(() => storage.ready.then(()=>storage.get("sc_personal_song_caches_v1",{})["audit-owner"][0].id)), "pwa-preserve-song");
    await page.evaluate(() => openDetail("pwa-preserve-song"));
    const chord = page.getByRole("button",{name:"Selecionar e ouvir acorde G",exact:true});
    assert.equal(await chord.isVisible(), true);
    await chord.tap();
    await page.getByRole("button",{name:"Pausar acorde G",exact:true}).waitFor();
    assert.deepEqual(errors, []);
    console.log("performance-progressive-ui: OK (atualização, biblioteca, artes da Busca, fundos, cifra, dados anteriores e áudio offline)");
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
