const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require('playwright'),root=path.resolve(__dirname,'..');
const server=http.createServer((req,res)=>{const file=path.resolve(root,new URL(req.url,'http://localhost').pathname.slice(1)||'index.html');if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return res.writeHead(404).end();res.writeHead(200,{'Content-Type':({'.html':'text/html','.js':'application/javascript','.css':'text/css','.webmanifest':'application/manifest+json','.png':'image/png'})[path.extname(file)]||'application/octet-stream'});fs.createReadStream(file).pipe(res);});
const song={id:'offline-song',title:'Canção Offline',artist:'Teste',key:'C',blocos:[{l:'Gancho',c:'C G\nGancho de teste'}],fullChordSheet:{content:'C        G\nLetra completa de teste',format:'chordpro',sourceType:'manual'},tablature:{instrument:'guitar',sections:[{title:'Intro',content:'e|--0--2--|\nB|--------|\nG|--------|\nD|--------|\nA|--------|\nE|--------|'}]}};
// O cache de repertórios só inclui escalas dos últimos sete dias em diante.
const dateInDays=days=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
const event={id:'offline-event',title:'Evento automático',remoteVersion:1,leaderId:'A',members:[{id:'A',name:'Músico A',role:'Liderança'}],repertoire:[{id:'offline-item',songId:song.id,shared:{key:'C'},personal:{key:'D',notes:'Minha entrada'}}],date:dateInDays(1)};
const oldEvent={...event,id:'offline-old-event',title:'Escala antiga',date:dateInDays(-14),repertoire:[]};
async function record(page){return page.evaluate(async()=>{if(!(await indexedDB.databases()).some(db=>db.name==='roudy-event-offline-v1'))return null;return new Promise((resolve,reject)=>{const open=indexedDB.open('roudy-event-offline-v1',1);open.onsuccess=()=>{const db=open.result;if(!db.objectStoreNames.contains('accounts')){db.close();resolve(null);return;}const r=db.transaction('accounts','readonly').objectStore('accounts').get('account:A');r.onsuccess=()=>{resolve(r.result||null);db.close();};r.onerror=()=>reject(r.error);};open.onerror=()=>reject(open.error);});});}
(async()=>{
  let browser;try{
    await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
    const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await context.addInitScript(()=>{
      if(!localStorage.getItem('offline-test-seeded')){localStorage.setItem('offline-test-seeded','1');localStorage.setItem('sc_personal_song_caches_v1',JSON.stringify({A:[]}));localStorage.setItem('sc_personal_event_caches_v1',JSON.stringify({A:[]}));localStorage.setItem('sc_legacy_library_owner_v1','A');localStorage.setItem('sc_legacy_events_owner_v1','A');localStorage.setItem('sc_events_v1','[]');localStorage.setItem('sc_songs_v1','[]');localStorage.setItem('sc_public_auth_config_v1',JSON.stringify({enabled:true,provider:'supabase',supabaseUrl:'https://offline-test.supabase.co',supabaseAnonKey:'public-test'}));localStorage.setItem('sb-offline-test-auth-token',JSON.stringify({access_token:'test-token',user:{id:'A',email:'a@example.test',user_metadata:{full_name:'Músico A'}}}));}
      if(navigator.onLine)window.supabase={createClient:()=>({auth:{getSession:async()=>({data:{session:JSON.parse(localStorage.getItem('sb-offline-test-auth-token'))}}),onAuthStateChange:()=>{},signOut:async()=>({})},channel:()=>({on(){return this;},subscribe(){return this;},unsubscribe(){}}),removeChannel:async()=>{}})};
    });
    await page.route('https://fonts.googleapis.com/**',r=>r.fulfill({contentType:'text/css',body:''}));
    await page.route('**/api/**',r=>{const url=new URL(r.request().url());let body={};if(url.pathname.endsWith('/auth/config'))body={enabled:true,supabaseUrl:'https://offline-test.supabase.co',supabaseAnonKey:'public-test'};else if(url.pathname.endsWith('/collaboration/me'))body={id:'A',name:'Músico A'};else if(url.pathname.endsWith('/collaboration/events'))body={events:[event,oldEvent]};else if(url.pathname.endsWith('/library/songs'))body={songs:[{clientId:'offline-client',version:1,songData:song,updatedAt:'2026-10-02'}]};else if(url.pathname.endsWith('/bands'))body={bands:[]};else if(url.pathname.endsWith('/messages'))body={messages:[]};return r.fulfill({json:body});});
    const url=`http://127.0.0.1:${server.address().port}/`;await page.goto(url,{waitUntil:'domcontentloaded'});
    const waitForEvents=()=>page.waitForFunction(()=>currentAuthState.authenticated&&!authLinking&&findEvent('offline-event')&&findEvent('offline-old-event'),null,{timeout:12000});
    await waitForEvents();
    let saved,pack;
    for(let i=0;i<80;i++){saved=await record(page);pack=saved?.packages?.find(entry=>entry.event.id===event.id);if(pack?.songs[0]?.song.fullChordSheet)break;await page.waitForTimeout(100);}
    assert.ok(pack?.songs[0]?.song.fullChordSheet,'a cópia completa da escala futura é gravada automaticamente');
    assert.equal(pack.songs[0].song.title,'Canção Offline');
    assert.ok(pack.songs[0].song.tablature);
    assert.equal(pack.event.repertoire[0].personalEdits.A.key,'D');
    assert.ok(!saved.packages.some(entry=>entry.event.id===oldEvent.id),'a escala antiga não entra na cópia automática de repertórios');
    await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller),null,{timeout:20000});
    await page.route('**/api/**',r=>r.abort('internetdisconnected'));
    await context.setOffline(true);const offlineResponse=await page.reload({waitUntil:'domcontentloaded'});
    assert.ok(offlineResponse?.fromServiceWorker(),'o PWA reabre pelo cache com a rede desligada');
    await waitForEvents();
    assert.equal(await page.locator('#login-gate').isVisible(),false,'sessão anterior abre sem SDK remoto');
    await page.evaluate(()=>{musicas=musicas.filter(s=>s.id!=='offline-song');renderMusicas();renderSetlists();});
    await page.waitForFunction(()=>{const local=findEvent('offline-event');return automaticEventOffline.song(local,local.repertoire[0])?.fullChordSheet;});
    await page.evaluate(()=>openStageFromEvent('offline-event'));await page.locator('#view-detail.stage-mode').waitFor();
    assert.match(await page.locator('#detail-content').innerText(),/Gancho/);
    await page.evaluate(()=>setSongPage(0,{animate:false}));
    const full=page.locator('#detail-content .song-page[aria-hidden="false"] .full-chord-sheet');
    assert.match((await full.locator('.cp-lyric').allTextContents()).join('').replace(/\s+/g,' '),/Letra completa de teste/i);
    // A tablatura fica nas páginas extras; o índice varia com os recursos da música.
    assert.equal(await page.locator('#song-page-indicator [aria-label="Tablaturas"]').count(),1);
    await page.evaluate(()=>setSongPage(3+SONG_EXTRA_VIEWS.indexOf('tablature'),{animate:false}));
    assert.match(await page.locator('#detail-content').innerText(),/0--2/);
    for(const width of [390,1440]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
    assert.equal(await page.getByText('Disponível offline',{exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:/Preparar.*offline/i}).count(),0);
    await page.evaluate(()=>{closeDetail();openEventSongEdit('offline-event','offline-item',null,'personal');});
    await page.locator('#event-song-edit-notes').fill('Ajuste salvo sem rede');
    await page.locator('#event-song-edit-save').click();
    await page.waitForFunction(()=>findEvent('offline-event').repertoire[0].personalEdits.A.notes==='Ajuste salvo sem rede');
    await page.evaluate(()=>automaticEventOffline.flush());
    const edited=await record(page);
    assert.equal(edited.packages.find(entry=>entry.event.id===event.id)?.event.repertoire[0].personalEdits.A.notes,'Ajuste salvo sem rede','a cópia IndexedDB inclui a edição pessoal feita offline');
    await page.reload({waitUntil:'domcontentloaded'});
    await waitForEvents();
    assert.equal(await page.evaluate(()=>findEvent('offline-event').repertoire[0].personalEdits.A.notes),'Ajuste salvo sem rede');
    // O botão real de sair protege os ajustes locais até que a conta possa sincronizar.
    const dialog=page.waitForEvent('dialog',{timeout:8000});
    const logout=page.evaluate(()=>logoutAppAccount());
    const notice=await dialog;
    const message=notice.message();
    await notice.accept();
    await logout;
    assert.match(message,/Conecte-se antes de sair/);
    assert.equal(await page.evaluate(()=>currentAuthState.authenticated),true,'sair sem rede não descarta a sessão nem o trabalho pendente');
    assert.equal(await page.evaluate(()=>findEvent('offline-event').repertoire[0].personalEdits.A.notes),'Ajuste salvo sem rede');
    assert.deepEqual(errors,[]);console.log('event-offline-ui.test.js: OK (janela de cache, IndexedDB, reabertura, resumo/cifra/tablatura, edição offline e proteção ao sair)');
  }finally{await browser?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
