const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const html = fs.readFileSync("index.html", "utf8");
const source = fs.readFileSync("js/library-backup-data.js", "utf8");
const pending = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return {promise,resolve}; };

(async () => {
  // O carregador é compartilhado por chamadas simultâneas e permite repetir após falha.
  const scripts = [];
  const browser = {document:{createElement:()=>({remove(){this.removed=true;}}),head:{appendChild:script=>scripts.push(script)}}};
  browser.window = browser;
  vm.runInNewContext(source, browser);
  const importerAttempt = browser.libraryBackupData.loadImporter();
  assert.equal(browser.libraryBackupData.loadImporter(), importerAttempt);
  assert.equal(scripts.length, 1);
  const rejected = assert.rejects(importerAttempt, /Tente novamente/);
  scripts[0].onerror();
  await rejected;
  assert.equal(scripts[0].removed, true);
  const importerRetry = browser.libraryBackupData.loadImporter();
  assert.equal(scripts.length, 2);
  browser.libraryImporter = { loaded:true };
  scripts[1].onload();
  assert.equal(await importerRetry, browser.libraryImporter);
  assert.equal(browser.libraryExporter, undefined);

  const extract = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
  const loader = {exporter:pending(),importer:pending()};
  let owner = "owner-a", downloads = 0, marked = 0, parses = 0;
  const toasts = [];
  const ctx = {
    currentAuthState:{authenticated:true}, musicas:[], medleyBlocos:[], storage:{get:()=>[]},
    accountProfile:()=>({}), loadAppSettings:()=>({}), currentInstrument:"guitar", scrollSpeed:24,
    stageFontSizes:[24], stageFontIndex:0, requireBackupIdentity:()=>owner, showToast:text=>toasts.push(text), alert:()=>{},
    libraryBackupData:{loadExporter:()=>loader.exporter.promise,loadImporter:()=>loader.importer.promise},
    librarySync:{markBackupReady(){marked++;return true;},getStatus:()=>({})}, renderLibrarySyncPanel:()=>{}
  };
  ctx.window = ctx;
  vm.runInNewContext([
    extract("async function exportarBiblioteca", "async function migrateLegacyEventsInBackground"),
    extract("async function importProfileBackup", "async function confirmLibrarySync"),
    extract("async function downloadMigrationBackup", "async function downloadSyncDiagnostics")
  ].join("\n"), ctx);
  const exporter = {export(context){downloads++;return {storedCount:0,payload:{escopo:{ownerId:context.ownerId}}};}};
  const migration=ctx.downloadMigrationBackup();
  assert.equal(marked,0,"sem exportar, não sinaliza backup concluído");
  owner="owner-b";
  loader.exporter.resolve(exporter);
  await migration;
  assert.equal(downloads,0,"não exporta os dados da nova conta depois de esperar pelo módulo");
  assert.equal(marked,0,"troca de conta não autoriza migração");
  assert.match(toasts.at(-1),/conta mudou/);
  await ctx.downloadMigrationBackup();
  assert.equal(downloads,1);
  assert.equal(marked,1,"o botão de migração confirma só depois de gerar o arquivo");
  const restore=ctx.importProfileBackup("{}");
  owner="owner-c";
  const refused=assert.rejects(restore,/conta mudou/);
  loader.importer.resolve({parse(){parses++;}});
  await refused;
  assert.equal(parses,0,"não lê a biblioteca da nova conta quando um arquivo antigo termina de carregar");
  console.log("backup-on-demand: OK (carga única, nova tentativa, isolamento de conta e confirmação de migração)");
})().catch(error=>{console.error(error);process.exitCode=1;});
