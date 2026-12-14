// ROUDY em Chromium móvel simulado, CPU 4× mais lenta, rede local e APIs isoladas.
// NODE_PATH/BROWSER_EXECUTABLE podem apontar para o Playwright/Chrome do ambiente.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const baseline = process.env.ROUDY_BENCH_BASELINE_DIR && path.resolve(process.env.ROUDY_BENCH_BASELINE_DIR);
let overrides = null;
const files = new Map();
const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".wav": "audio/wav", ".webmanifest": "application/manifest+json" };
const cpu = 4;
const runs = Number(process.env.ROUDY_BENCH_RUNS || 5);
const measureCamera = process.env.ROUDY_BENCH_CAMERA === "1";
const measureBackup = process.env.ROUDY_BENCH_BACKUP === "1";
if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new Error("Use de 1 a 20 medições.");
function localFile(relative) {
  const file = path.resolve(root, relative);
  if (!file.startsWith(root + path.sep)) return null;
  const alternate = overrides && path.resolve(overrides, relative);
  return alternate?.startsWith(overrides + path.sep) && fs.statSync(alternate, { throwIfNoEntry:false })?.isFile() ? alternate : file;
}
const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  if (pathname.startsWith("/api/")) return response.writeHead(200, { "Content-Type": "application/json" }).end('{"enabled":false}');
  const file = localFile(pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1)));
  if (!file || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return response.writeHead(404).end();
  if (!files.has(file)) files.set(file, fs.readFileSync(file));
  const bytes = files.get(file);
  return response.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream", "Content-Length": bytes.length, "Cache-Control": "no-store" }).end(bytes);
});

function precache() {
  const sw = fs.readFileSync(localFile("service-worker.js"), "utf8");
  const urls = [...sw.matchAll(/^\s+"(\.\/[^"]+)"[,]?\s*$/gm)].map(match => match[1]);
  return { files: urls.length, rawBytes: urls.reduce((sum, url) => sum + fs.statSync(localFile(url.split("?")[0])).size, 0) };
}

async function measure(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: "pt-BR" });
  try {
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    if (measureCamera) await context.grantPermissions(["camera"], { origin: new URL(origin).origin });
    await context.addInitScript(base => {
      window.SIMPLIFICANDO_CIFRAS_CONFIG = { API_BASE_URL: base };
      window.roudyBenchTasks = [];
      new PerformanceObserver(list => list.getEntries().forEach(item => window.roudyBenchTasks.push([item.startTime, item.duration])))
        .observe({ type: "longtask", buffered: true });
    }, origin);
    if (measureCamera) await context.addInitScript(() => {
      const original = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
      if (!original) return;
      window.roudyCameraBench = {};
      document.addEventListener("click", event => {
        if (!event.target.closest(".roudy-search-camera")) return;
        window.roudyCameraBench = { touch: performance.now() };
        const rendered = new MutationObserver(() => {
          if (!document.querySelector(".roudy-camera")) return;
          window.roudyCameraBench.dialog = performance.now();
          rendered.disconnect();
        });
        rendered.observe(document.body, { childList:true });
      }, true);
      navigator.mediaDevices.getUserMedia = constraints => {
        const probe = window.roudyCameraBench;
        probe.permission = performance.now();
        probe.activation = navigator.userActivation.isActive;
        return original(constraints);
      };
    });
    if (measureBackup) await context.addInitScript(() => {
      window.roudyBackupBench = {};
      document.addEventListener("click", event => {
        const action=event.target.closest("[onclick]")?.getAttribute("onclick");
        if(action==="exportarBiblioteca()") window.roudyBackupBench.exportTap=performance.now();
        if(action==="selectLibraryBackup()") window.roudyBackupBench.importTap=performance.now();
      },true);
      document.addEventListener("change",event=>{
        if(event.target.matches('input[type="file"][accept="application/json,.json"]'))window.roudyBackupBench.fileChanged=performance.now();
      },true);
      const choose=HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click=function(...args){
        if(this.matches('input[type="file"][accept="application/json,.json"]'))window.roudyBackupBench.chooser=performance.now();
        return choose.apply(this,args);
      };
      const download=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(...args){
        if(this.download.startsWith("roudy-biblioteca-")){
          window.roudyBackupBench.download=performance.now();
          window.roudyBackupBench.activation=navigator.userActivation.isActive;
        }
        return download.apply(this,args);
      };
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
    page.setDefaultTimeout(30000);
    const open = async mustBeCached => {
      const response = await page.goto(origin, { waitUntil: "domcontentloaded" });
      if (mustBeCached) assert.ok(response.fromServiceWorker(), "reabertura offline usa o Service Worker real");
      await page.waitForFunction(() => loginGateAuthReady && typeof homePlaylists?.openLibrary === "function");
      const guest = page.getByRole("button", { name: "Continuar sem login" });
      if (await guest.isVisible()) await guest.click();
      await page.locator('#pane-musicas[data-home-view="home"] .home-playlists').waitFor();
      return page.evaluate(() => {
        const ready = performance.now(), nav = performance.getEntriesByType("navigation")[0];
        return { homeMs: Math.round(ready), dclMs: Math.round(nav.domContentLoadedEventEnd),
          blockingMs: Math.round(window.roudyBenchTasks.filter(([start]) => start < ready).reduce((total, [, duration]) => total + Math.max(0, duration - 50), 0)) };
      });
    };
    const cold = await open(false);
    const cameraBoot = measureCamera ? await page.evaluate(() => performance.getEntriesByType("resource")
      .filter(item => /\/camera-(?:entry|capture)\.js(?:\?|$)/.test(item.name))
      .map(item => ({ file:new URL(item.name).pathname, bytes:item.decodedBodySize }))) : null;
    const backupBoot = measureBackup ? await page.evaluate(() => performance.getEntriesByType("resource")
      .filter(item => /\/(?:library-backup-data|library-recovery|export-library|import-library)\.js(?:\?|$)/.test(item.name))
      .map(item => ({file:new URL(item.name).pathname,bytes:item.decodedBodySize}))) : null;
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const cacheReadyMs = await page.evaluate(() => Math.round(performance.now()));
    await page.goto("about:blank");
    const warm = await open(false);
    await page.goto("about:blank");
    await context.setOffline(true);
    const offline = await open(true);
    let camera = null;
    if (measureCamera) {
      await page.evaluate(() => openPrimarySearchTab());
      await page.getByRole("button", { name:"Fotografar ou importar uma cifra" }).tap();
      await page.waitForFunction(() => {
        const video = document.querySelector(".roudy-camera-video");
        return video?.readyState >= 2 && window.roudyCameraBench.dialog > 0;
      });
      camera = await page.evaluate(() => {
        const {touch,permission,dialog,activation} = window.roudyCameraBench;
        return { requestMs:Math.round(permission-touch), dialogMs:Math.round(dialog-touch), previewMs:Math.round(performance.now()-touch), activation };
      });
      assert.equal(camera.activation, true, "permissão é pedida durante o gesto original");
      await page.getByRole("button", { name:"Fechar câmera" }).click();
    }
    let backup=null;
    if(measureBackup){
      await page.evaluate(()=>openLibrarySync());
      const advanced=page.locator(".sync-advanced");
      await advanced.locator("summary").click();
      const report=page.waitForEvent("download");
      page.once("dialog",dialog=>dialog.dismiss());
      await page.getByRole("button",{name:"Exportar Backup do Perfil"}).click();
      const downloaded=await report;
      assert.match(downloaded.suggestedFilename(),/^roudy-biblioteca-/);
      assert.equal(JSON.parse(fs.readFileSync(await downloaded.path(),"utf8")).versao,3);
      const select=page.waitForEvent("filechooser");
      await page.getByRole("button",{name:"Importar Backup de Perfil"}).click();
      const payload={formato:"simplificando-cifras-exportacao",versao:3,origens:{sessaoAtual:{musicas:[{id:"roudy-bench-import",title:"Música do benchmark",key:"G",blocos:[{l:"Entrada",c:"G D"}]}]}}};
      await (await select).setFiles({name:"backup-benchmark.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(payload))});
      await page.waitForFunction(()=>musicas.some(song=>song.id==="roudy-bench-import"));
      backup=await page.evaluate(()=>{
        const {exportTap,download,activation,importTap,chooser,fileChanged}=window.roudyBackupBench;
        return {exportMs:Math.round(download-exportTap),chooserMs:Math.round(chooser-importTap),importMs:Math.round(performance.now()-fileChanged),activation};
      });
      assert.equal(backup.activation,true,"download local ainda ocorre com a ativação do gesto");
    }
    return { cold, warm, offline, cacheReadyMs, ...(measureCamera ? {camera,cameraBoot} : {}), ...(measureBackup ? {backup,backupBoot} : {}) };
  } finally {
    await context.close();
  }
}

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE || undefined,
      args:measureCamera ? ["--use-fake-device-for-media-stream"] : [] });
    const origin = `http://127.0.0.1:${server.address().port}/`;
    const variants = baseline ? [{name:"before",path:baseline,samples:[]},{name:"after",path:null,samples:[]}] : [{name:"after",path:null,samples:[]}];
    for (let i = 0; i < runs; i++) {
      // Alterne a ordem para que aquecimento e carga do computador não favoreçam uma versão.
      for (const variant of i % 2 ? [...variants].reverse() : variants) {
        overrides=variant.path;
        variant.samples.push(await measure(browser, origin));
      }
    }
    const median = values => { const sorted = [...values].sort((a, b) => a - b), half = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2; };
    const reports=Object.fromEntries(variants.map(({name,path,samples})=>{
      overrides=path;
      const summary = Object.fromEntries(["cold", "warm", "offline"].map(flow => [flow, Object.fromEntries(["homeMs", "dclMs", "blockingMs"].map(metric => [metric, median(samples.map(sample => sample[flow][metric]))]))]));
      summary.cacheReadyMs = median(samples.map(sample => sample.cacheReadyMs));
      if (measureCamera) {
        summary.camera = Object.fromEntries(["requestMs","dialogMs","previewMs"].map(metric => [metric,median(samples.map(sample => sample.camera[metric]))]));
        summary.camera.bootBytes = median(samples.map(sample => sample.cameraBoot.reduce((sum, item) => sum + item.bytes, 0)));
      }
      if(measureBackup){
        summary.backup=Object.fromEntries(["exportMs","chooserMs","importMs"].map(metric=>[metric,median(samples.map(sample=>sample.backup[metric]))]));
        summary.backup.bootBytes=median(samples.map(sample=>sample.backupBoot.reduce((sum,item)=>sum+item.bytes,0)));
      }
      return [name,{cpu,runs,browser:browser.version(),precache:precache(),summary,samples}];
    }));
    const output = JSON.stringify(baseline ? reports : reports.after, null, 2);
    if (process.env.ROUDY_BENCH_OUTPUT) fs.writeFileSync(process.env.ROUDY_BENCH_OUTPUT, output + "\n", { flag: "wx" });
    console.log(JSON.stringify(baseline ? {before:reports.before.summary,after:reports.after.summary} : reports.after.summary));
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
