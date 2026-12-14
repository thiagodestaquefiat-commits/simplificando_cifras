const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const projectRoot = path.resolve(__dirname, "..");
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  const relativePath = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  const filePath = path.resolve(projectRoot, relativePath);
  if (!filePath.startsWith(projectRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    response.writeHead(404).end("Not found");
    return;
  }
  const types = { ".html": "text/html; charset=utf-8", ".js": "application/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".webmanifest": "application/manifest+json" };
  response.writeHead(200, { "Content-Type": types[path.extname(filePath)] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(response);
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const executablePath = [process.env.BROWSER_EXECUTABLE, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"].find((candidate) => candidate && fs.existsSync(candidate));
  const browser = await chromium.launch({ headless: true, executablePath });
  const context = await browser.newContext({ viewport: { width: 390, height: 760 }, serviceWorkers: "block" });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  const blocks = Array.from({ length: 16 }, (_, index) => ({ l: `Parte ${index + 1}`, c: "C G Am F\nTrecho para testar a rolagem do conteúdo" }));
  await context.addInitScript(({ blocks }) => {
    const songs = [{ id: "youtube-song", title: "Bondade de Deus", artist: "Isaias Saad", key: "D", capo: "", blocos: blocks, youtubeVideoId: "video-123", youtubeUrl: "https://www.youtube.com/watch?v=video-123", youtubeChannelTitle: "Isaias Saad", coverUrl: "https://i.ytimg.com/vi/video-123/hqdefault.jpg" }];
    localStorage.setItem("sc_songs_v1", JSON.stringify(songs));
    localStorage.setItem("cifras_musicas_v1", JSON.stringify(songs));
  }, { blocks });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
  await page.route("**/api/auth/config", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ enabled: false, provider: "local" }) }));
  await page.route("**/api/youtube/search**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ provider: "youtube", videos: [{ videoId: "result-1", title: "Bondade de Deus (Oficial)", channelTitle: "Isaias Saad", thumbnailUrl: "https://i.ytimg.com/vi/result-1/hqdefault.jpg", youtubeUrl: "https://www.youtube.com/watch?v=result-1", publishedAt: null }] })
  }));
  await page.route("https://www.youtube.com/iframe_api", (route) => route.fulfill({
    status: 200,
    contentType: "application/javascript",
    body: `window.YT={Player:function(id,options){var old=document.getElementById(id);var frame=document.createElement('iframe');var current=32,state=1,seekCount=0;frame.id=id;frame.className=old.className;frame.title='YouTube video player';old.replaceWith(frame);window.__ytTest={setTime:function(value){current=value},getSeekCount:function(){return seekCount}};this.destroy=function(){frame.remove()};this.pauseVideo=function(){state=2;options.events.onStateChange({data:2,target:this})};this.playVideo=function(){state=1;options.events.onStateChange({data:1,target:this})};this.getPlayerState=function(){return state};this.getDuration=function(){return 240};this.getCurrentTime=function(){return current};this.seekTo=function(value){current=value;seekCount++};setTimeout(()=>options.events.onReady({target:this}),0);}};window.onYouTubeIframeAPIReady();`
  }));

  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => loginGateAuthReady);
    const guest = page.getByRole("button", { name: "Continuar sem login" });
    if (await guest.isVisible()) await guest.click();
    // A busca do YouTube é feita no detalhe da música, não no antigo painel da Home.
    await page.evaluate(() => homePlaylists.openLibrary());
    await page.locator("#lista-musicas").getByText("Bondade de Deus", { exact: true }).click();
    const player = page.locator("#youtube-song-player");
    await player.waitFor({ state: "visible" });
    const diagramScale = await page.locator(".chord-card svg").first().evaluate((svg) => Number(svg.getAttribute("width")) / svg.viewBox.baseVal.width);
    assert.ok(Math.abs(diagramScale - .65) < .01, `escala esperada 65%, recebida ${diagramScale}`);
    assert.equal(await page.locator(".chord-card").first().evaluate((node) => getComputedStyle(node).borderStyle), "none", "os diagramas não devem usar cartões contornados");
    assert.equal(await page.locator(".chord-card").first().evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(0, 0, 0)", "os diagramas seguem o fundo escuro do modo estudo");
    assert.equal(await page.locator("#chord-diagrams-section").evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(0, 0, 0)", "a seção de diagramas mantém o fundo escuro");
    assert.equal(await page.locator(".chord-line").first().evaluate((node) => getComputedStyle(node).fontSize), "18px", "as cifras devem usar a escala musical base");
    assert.equal(await page.locator(".letra-linha").first().evaluate((node) => getComputedStyle(node).fontSize), "18px", "as letras devem usar a escala musical base");
    assert.equal(await player.evaluate((node) => getComputedStyle(node).position), "relative", "o player deve sair naturalmente da viewport durante a leitura");
    assert.equal(await page.getByRole("button", { name: "Abrir vídeo de Bondade de Deus" }).count(), 0);

    await page.locator("iframe#youtube-iframe-player").waitFor({ state: "visible" });
    await page.waitForFunction(() => Boolean(window.__ytTest) && youtubePlayer.getDuration() === 240, null, { timeout: 10000 });
    assert.equal(await page.locator(".youtube-player-bar").count(), 0, "o cabeçalho acima do vídeo deve ser removido");
    assert.equal(await page.locator(".youtube-player-status").evaluate((node) => node.classList.contains("is-visually-hidden")), true, "o status deve permanecer apenas para leitores de tela");
    const actions = page.locator(".youtube-player-actions");
    assert.equal(await actions.evaluate((node) => node.classList.contains("is-visible")), true, "as opções devem aparecer ao abrir o vídeo");
    assert.equal(await page.getByRole("button", { name: "Selecionar trecho para repetir" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Repetir trecho" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Ativar miniplayer flutuante" }).count(), 1);
    const closeVideo = player.getByRole("button", { name: "Fechar vídeo", exact: true });
    assert.equal(await closeVideo.count(), 1);
    await page.waitForFunction(() => !document.querySelector(".youtube-player-actions").classList.contains("is-visible"), null, { timeout: 6500 });
    const frameBox = await page.locator("#youtube-iframe-player").boundingBox();
    await page.mouse.click(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
    await page.waitForFunction(() => document.querySelector(".youtube-player-actions").classList.contains("is-visible"), null, { timeout: 1500 });
    const dimensions = await page.locator("#youtube-iframe-player").evaluate((node) => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }));
    assert.ok(dimensions.width >= 200 && dimensions.height >= 200, JSON.stringify(dimensions));
    const scroll = await player.evaluate((node) => {
      const detail = document.getElementById("view-detail");
      const topBefore = node.getBoundingClientRect().top, scrollBefore = detail.scrollTop;
      detail.scrollTop += 700;
      return { moved: topBefore - node.getBoundingClientRect().top, scrolled: detail.scrollTop - scrollBefore };
    });
    assert.ok(scroll.scrolled > 0, "o detalhe tem conteúdo para rolar");
    assert.ok(Math.abs(scroll.moved - scroll.scrolled) <= 1, "o player acompanha a rolagem real em vez de ficar fixo");

    await page.evaluate(() => { closeDetail(); openDetail('youtube-song'); });
    await page.locator('iframe#youtube-iframe-player').waitFor({ state: 'visible' });
    await page.waitForFunction(() => youtubePlayer.getDuration() === 240, null, { timeout: 10000 });
    assert.equal(await page.getByRole('button', { name: 'Abrir vídeo de Bondade de Deus' }).count(), 0, 'ao voltar à música, o vídeo já deve reaparecer expandido');

    await page.getByRole("button", { name: "Repetir trecho" }).click();
    const repeatPanel = page.getByRole("dialog", { name: "Selecionar trecho para repetir" });
    await repeatPanel.waitFor({ state: "visible" });
    const sliders = repeatPanel.locator("input[type=range]");
    await sliders.nth(0).evaluate((node) => { node.value = "45"; node.dispatchEvent(new Event("input", { bubbles: true })); });
    await sliders.nth(1).evaluate((node) => { node.value = "60"; node.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.waitForTimeout(4650);
    assert.equal(await actions.evaluate((node) => node.classList.contains("is-visible")), true, "o menu deve permanecer visível enquanto o seletor de trecho estiver aberto");
    await page.getByRole("button", { name: "Ativar repetição do trecho" }).click();
    assert.equal(await repeatPanel.isVisible(), true, "o seletor deve continuar visível após ativar a repetição");
    for (let repeat = 0; repeat < 2; repeat++) {
      const before = await page.evaluate(() => {
        const count = window.__ytTest.getSeekCount();
        window.__ytTest.setTime(61);
        return count;
      });
      await page.waitForFunction((count) => window.__ytTest.getSeekCount() > count && youtubePlayer.getCurrentTime() === 45, before);
    }
    await page.getByRole("button", { name: "Repetir trecho" }).click();
    assert.equal(await page.evaluate(() => window.youtubePlayer.getSegmentLoop()), null, "o segundo clique deve desativar a repetição");
    await page.getByRole("button", { name: "Ativar miniplayer flutuante" }).click();
    assert.equal(await player.evaluate((node) => node.classList.contains("is-floating")), true, "o player deve entrar no modo flutuante");
    const floatingDimensions = await page.locator("#youtube-iframe-player").evaluate((node) => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }));
    assert.deepEqual(floatingDimensions, { width: 200, height: 200 }, JSON.stringify(floatingDimensions));
    const bar = page.locator(".youtube-player-floating-grip");
    const beforeDrag = await player.boundingBox();
    const barBox = await bar.boundingBox();
    await page.mouse.move(barBox.x + 20, barBox.y + 20);
    await page.mouse.down();
    await page.mouse.move(barBox.x + 5, barBox.y + 70, { steps: 3 });
    await page.mouse.up();
    const afterDrag = await player.boundingBox();
    assert.notEqual(Math.round(afterDrag.y), Math.round(beforeDrag.y), "o miniplayer deve poder ser arrastado");

    await closeVideo.click();
    assert.equal(await page.locator("#youtube-iframe-player").count(), 0, "o iframe deve ser removido ao fechar");
    const search = page.locator("#youtube-song-search-input");
    await search.waitFor({ state: "visible" });
    assert.equal(await page.getByRole("button", { name: "Abrir vídeo de Bondade de Deus" }).count(), 0);
    await search.fill("Bondade");
    await page.getByRole("button", { name: "Pesquisar vídeo no YouTube" }).click();
    await page.getByRole("button", { name: "Selecionar e abrir Bondade de Deus (Oficial)" }).click();
    await page.waitForFunction(() => musicas.find(song => song.id === "youtube-song")?.youtubeVideoId === "result-1");
    await page.locator("iframe#youtube-iframe-player").waitFor();
    assert.deepEqual(errors, []);
    console.log("youtube-player-ui.test.js: OK (controles, repetição A–B, miniplayer, busca no detalhe e troca de gravação)");
  } finally {
    await context.close();
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
