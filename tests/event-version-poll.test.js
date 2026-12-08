// Evento aberto: o app confere só a versão e baixa o evento inteiro apenas quando mudou.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");
assert.match(html, /setInterval\(refreshOpenEventFromCloud,3000\)/, "o evento aberto confere a cada 3 s");
assert.match(html, /remoteVersion==null&&Date\.now\(\)-eventLiveFullFetchAt<10000/, "sem a pergunta leve, o evento inteiro não é baixado mais que a cada 10 s");
assert.match(html, /visibilitychange[^\n]*refreshOpenEventFromCloud/, "ao voltar para o app, confere na hora");
assert.match(html, /eventCollaboration\.getEventVersion\(eventId\)/, "a conferência usa a versão leve do evento capturado");

const values = new Map();
let mode = "novo";
let version = 4;
const calls = [];
global.window = global;
global.storage = { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, set: (key, value) => { values.set(key, value); return true; } };
global.apiConfig = { collaborationEndpoint: (path) => "https://api.example/api/collaboration" + path };
global.appAuth = { getState: () => ({ authenticated: true, user: { id: "user-1" } }), getAccessToken: () => "token" };
global.eventModel = { create: (value) => value };
function response(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body }; }
global.fetch = async (url) => {
  calls.push(url);
  if (url.endsWith("/events/event-1/version")) {
    if (mode === "offline") throw new Error("sem rede");
    return response(200, { id: "event-1", remoteVersion: version });
  }
  if (url.endsWith("/events/event-gone/version")) return response(404, { erro: { codigo: "evento_nao_encontrado", mensagem: "x" } });
  throw new Error("Rota inesperada: " + url);
};
require("../js/event-collaboration-client.js");

(async () => {
  const client = global.eventCollaboration;
  assert.equal(await client.getEventVersion("event-1"), 4);
  version = 5;
  assert.equal(await client.getEventVersion("event-1"), 5);

  // Evento apagado: não desliga a conferência leve para os outros eventos.
  assert.equal(await client.getEventVersion("event-gone"), null);
  assert.equal(await client.getEventVersion("event-1"), 5);

  // Servidor antigo ou navegador bloqueando (o fetch falha): devolve null para o app
  // usar o caminho completo, e não pergunta de novo por 5 minutos.
  mode = "offline";
  assert.equal(await client.getEventVersion("event-1"), null);
  const before = calls.length;
  assert.equal(await client.getEventVersion("event-1"), null);
  assert.equal(calls.length, before, "depois de uma falha, espera antes de perguntar de novo");

  const realNow = Date.now;
  Date.now = () => realNow() + 6 * 60 * 1000;
  mode = "novo";
  assert.equal(await client.getEventVersion("event-1"), 5, "depois de 5 minutos volta a usar a pergunta leve");
  Date.now = realNow;

  // Um retorno atrasado não pode reabrir Eventos enquanto o usuário está na Busca.
  let release, markRequested;
  const requested = new Promise(resolve=>{markRequested=resolve});
  const view = { style:{display:"flex"} }, event = { id:"aberto", remoteVersion:1 };
  const sandbox = {
    eventLiveRefreshRunning:false,eventLiveFullFetchAt:0,eventOfficialKeyBusy:new Set(),eventSyncRunning:false,
    currentAuthState:{authenticated:true},currentSdId:event.id,appCurrentUser:{id:"owner"},
    document:{visibilityState:"visible",getElementById:()=>view},navigator:{onLine:true},findEvent:()=>event,
    refreshVisibleEventDetails(){},localCommits:new Map(),
    eventCollaboration:{getEventVersion:async()=>2,getEvent:()=>{markRequested(true);return new Promise(resolve=>{release=resolve});}},
    eventRepository:{upsert:()=>{throw Error("Resposta obsoleta");}},
    openSD:()=>{throw Error("Evento reaberto indevidamente");},collaborationAllowsOffline:()=>false,
    console:{warn:error=>assert.fail(String(error))}
  };
  const source = html.slice(html.indexOf("async function refreshOpenEventFromCloud()"),html.indexOf("setInterval(refreshOpenEventFromCloud"));
  vm.runInNewContext(source,sandbox);
  const refresh = sandbox.refreshOpenEventFromCloud();
  assert.equal(await Promise.race([requested,refresh.then(()=>false)]),true,"o download começou com o evento aberto");
  view.style.display = "none";
  release({id:event.id,remoteVersion:2});
  await refresh;
  assert.equal(sandbox.eventLiveRefreshRunning,false);

  view.style.display="flex";
  const requestedAgain=new Promise(resolve=>{markRequested=resolve;});
  const concurrent=sandbox.refreshOpenEventFromCloud();
  assert.equal(await Promise.race([requestedAgain,concurrent.then(()=>false)]),true);
  event.pendingShared=true; // Nova música salva enquanto o GET estava em trânsito.
  release({id:event.id,remoteVersion:2});
  await concurrent;
  assert.equal(event.pendingShared,true,"a leitura atrasada não troca o rascunho local");
  await testAutomaticRepertoireSync();
  console.log("event-version-poll.test.js: OK");
})().catch((error) => { console.error(error); process.exit(1); });

async function testAutomaticRepertoireSync() {
  const view = {style:{display:"flex"},scrollTop:180}, study = {style:{display:"none"}}, calls = [];
  const song = (id, key) => ({id, songId:id, shared:{key,songData:{id}}});
  const base = {id:"event",remoteVersion:1,syncState:"synced",repertoire:[song("one","C")]};
  let remote = {...base,remoteVersion:2,repertoire:[song("one","D"),song("two","E")]};
  let timer, completeUpload;
  const notices = [];
  const cx = {
    navigator:{onLine:true}, document:{visibilityState:"visible",getElementById:id=>id==="view-sd"?view:id==="view-detail"?study:null},
    currentAuthState:{authenticated:true,user:{id:"member"}}, appCurrentUser:{id:"member"}, currentSdId:"event",
    eventMigrationCandidate:false,eventBackgroundSyncReady:true,eventSyncRunning:false,eventOfficialKeyBusy:new Set(),eventRepertoireDrag:null,
    localCommits:new Map(),setlists:[base],searchEventListAvailable:false,
    setTimeout:callback=>{timer=callback;return 1;}, clearTimeout:()=>{timer=null;},
    findEvent:id=>cx.setlists.find(event=>event.id===id),
    eventModel:{isLeader:(_event,id)=>id==="leader"},
    eventRepository:{upsert:(_,event)=>({events:[event]}),save:()=>true,
      reconcileRemote:(local,listed)=>local[0]?.pendingShared?local:listed},
    renderSetlists(){}, refreshBands:async()=>{}, showToast:message=>assert.fail(message),
    console:{warn:message=>notices.push(message)},
    eventCollaboration:{ensureRegistered:async()=>{},flushEventDeletionQueue:async()=>{},flushPersonalQueue:async()=>[],
      listEvents:async()=>[remote], saveSharedEvent:(event)=>{
        calls.push(event);
        return new Promise(resolve=>{completeUpload=()=>{
          remote={...event,remoteVersion:remote.remoteVersion+1,syncState:"synced",pendingShared:false};
          resolve(remote);
        };});
      }}
  };
  vm.createContext(cx);
  const slice = (a,b) => html.slice(html.indexOf(a), html.indexOf(b,html.indexOf(a)+a.length));
  vm.runInContext(slice("let eventUploadTimer", "const EVENT_NOTICE_READ_KEY"),cx);
  vm.runInContext(slice("let renderedEventVersion", "function openSD(id"),cx);
  vm.runInContext('renderedEventVersion={id:"event",owner:"member",version:1}',cx);
  const renders=[];
  cx.openSD=(id,opts)=>{
    renders.push({id,key:cx.findEvent(id).repertoire[0].shared.key,count:cx.findEvent(id).repertoire.length,opts});
    vm.runInContext('renderedEventVersion={id:"event",owner:appCurrentUser.id,version:setlists[0].remoteVersion}',cx);
  };
  await cx.syncEventsNow(true);
  assert.deepEqual(renders.map(({key,count})=>[key,count]),[["D",2]],"receber o tom e a nova música já redesenha a tela");
  assert.ok(renders[0].opts.preserveScroll&&!renders[0].opts.refreshChat);
  await cx.syncEventsNow(true);
  assert.equal(renders.length,1,"mesma versão não redesenha");
  remote={...remote,remoteVersion:3};
  study.style.display="flex";
  await cx.syncEventsNow(true);
  assert.equal(renders.length,1,"não interfere no Estudo/Palco");
  study.style.display="none";
  cx.refreshVisibleEventDetails();
  assert.equal(renders.length,2,"ao voltar ao evento aplica a versão que já chegou");

  cx.appCurrentUser={id:"leader"};cx.currentAuthState.user={id:"leader"};
  const pending = (event,id) => ({...event,syncState:"pending",pendingShared:true,updatedAt:id,repertoire:[...event.repertoire,song(id,"G")]});
  cx.setlists=[pending(remote,"three")];
  cx.navigator.onLine=false;cx.scheduleEventUpload();
  assert.equal(timer,undefined,"offline mantém o rascunho");
  cx.navigator.onLine=true;cx.scheduleEventUpload();
  timer();const firstPass=cx.syncEventsNow(true);
  for(let turn=0;turn<20&&!completeUpload;turn++)await Promise.resolve();
  assert.equal(typeof completeUpload,"function","agendou o primeiro envio");
  cx.setlists=[pending(cx.setlists[0],"four")];
  cx.scheduleEventUpload();timer(); // O timer vence enquanto a primeira gravação ainda está em trânsito.
  completeUpload();completeUpload=null;
  await firstPass;
  assert.equal(cx.setlists[0].repertoire.length,4,"a confirmação mais antiga não descarta a segunda inclusão");
  assert.equal(cx.setlists[0].remoteVersion,4,"a próxima tentativa parte da versão confirmada");
  timer();const secondPass=cx.syncEventsNow(true);
  for(let turn=0;turn<20&&!completeUpload;turn++)await Promise.resolve();
  assert.equal(typeof completeUpload,"function","agendou a inclusão feita em trânsito");
  completeUpload();await secondPass;
  assert.equal(remote.repertoire.length,4);
  assert.equal(cx.setlists[0].pendingShared,false);
  assert.equal(calls.length,2,"sem depender do gesto nem repetir o envio confirmado");
  assert.deepEqual(notices,[]);
}
