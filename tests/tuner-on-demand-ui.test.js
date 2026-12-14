const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const baselineRef = process.env.ROUDY_TUNER_BASELINE;
const before = baselineRef && Object.fromEntries(['index.html', 'js/tuner.js'].map(file =>
  [file, execFileSync('git', ['show', `${baselineRef}:${file}`], { cwd:root, maxBuffer:4*1024*1024 })]));
const engineRequest = url => new URL(url).pathname === '/js/tuner.js';
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) return res.writeHead(200, {'Content-Type':'application/json'}).end('{"enabled":false}');
  const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  const file = path.resolve(root, relative);
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, {throwIfNoEntry:false})?.isFile()) return res.writeHead(404).end();
  res.writeHead(200, {'Content-Type':({'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json','.webmanifest':'application/manifest+json'})[path.extname(file)] || 'application/octet-stream','Cache-Control':'no-store'});
  if (before && (url.searchParams.get('bench') === 'before' || (relative === 'js/tuner.js' && url.search === '?v=5')) && before[relative]) return res.end(before[relative]);
  fs.createReadStream(file).pipe(res);
});

async function fixture(browser, { offlineCache=false, slow=false, nativeAudio=false }={}) {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:offlineCache?'allow':'block'});
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route=>route.abort());
  await context.addInitScript(useNativeAudio => {
    window.pilot = {calls:[],stops:0,tasks:[],blockCapture:false,pending:null,startedAt:null};
    new PerformanceObserver(list=>list.getEntries().forEach(e=>pilot.tasks.push(e.duration))).observe({type:'longtask',buffered:true});
    document.addEventListener('click',event=>{
      if(event.target.closest('[onclick="openTuner()"]'))pilot.startedAt=performance.now();
    },true);
    if(useNativeAudio)return;
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia(){
      pilot.calls.push({gesture:navigator.userActivation.isActive,engineReady:!!window.appTuner});
      const stream={getTracks:()=>[{stop(){pilot.stops++;}}]};
      return pilot.blockCapture?new Promise(resolve=>{pilot.pending=()=>resolve(stream);}):Promise.resolve(stream);
    }}});
    window.AudioContext=class {
      sampleRate=48000;
      async resume(){}
      async close(){}
      createMediaStreamSource(){return {connect(){},disconnect(){}};}
      createAnalyser(){return {fftSize:4096,frequencyBinCount:2048,getFloatTimeDomainData(samples){samples.fill(0);},getFloatFrequencyData(samples){samples.fill(-100);},disconnect(){}};}
    };
  },nativeAudio);
  const page=await context.newPage(),errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',request=>{if(engineRequest(request.url()))requests.push(request.url());});
  if(slow)await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate',{rate:4});
  return {context,page,errors,requests};
}

async function enter(page, pathAndQuery='/') {
  await page.goto(`http://127.0.0.1:${server.address().port}${pathAndQuery}`, {waitUntil:'domcontentloaded'});
  const guest=page.getByRole('button',{name:'Continuar sem login'});
  await page.waitForFunction(()=>loginGateAuthReady);
  if(await guest.isVisible())await guest.click();
}

async function clickTuner(page){
  await page.evaluate(()=>openToolsMenu());
  await page.locator('#modal-body [onclick="openTuner()"]').click();
}

async function benchmark(browser){
  const data={before:[],after:[]};
  for(const phase of ['before','after','after','before','before','after','after','before','before','after']){
    const {context,page,requests,errors}=await fixture(browser,{slow:true});
    try{
      await enter(page,`/?bench=${phase}`);
      const startup=await page.evaluate(async()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        return {readyMs:Math.round(performance.now()),longestMs:Math.round(Math.max(0,...pilot.tasks)),blockingMs:Math.round(pilot.tasks.reduce((total,time)=>total+Math.max(0,time-50),0)),tunerBytes:performance.getEntriesByType('resource').filter(e=>new URL(e.name).pathname==='/js/tuner.js').reduce((total,e)=>total+e.decodedBodySize,0)};
      });
      const tunerRequestsAtStartup=requests.length;
      assert.equal(tunerRequestsAtStartup,phase==='before'?1:0);
      await clickTuner(page);
      await page.locator('#tuner-panel.is-listening').waitFor();
      const firstUseMs=await page.evaluate(()=>Math.round(performance.now()-pilot.startedAt));
      assert.deepEqual(errors,[]);
      data[phase].push({...startup,tunerRequestsAtStartup,firstUseMs});
    }finally{await context.close();}
  }
  const median=(rows,key)=>rows.map(row=>row[key]).sort((a,b)=>a-b)[Math.floor(rows.length/2)];
  for(const [phase,rows] of Object.entries(data))console.log(phase,JSON.stringify(Object.fromEntries(Object.keys(rows[0]).map(key=>[key,median(rows,key)]))),JSON.stringify(rows));
}

async function regression(browser){
  // Primeira abertura com cache já instalado, mas motor nunca executado.
  const offline=await fixture(browser,{offlineCache:true});
  try{
    const {context,page,errors}=offline;
    await enter(page);
    await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
    const entry=await page.evaluate(()=>caches.match('./js/tuner.js?v=6').then(Boolean));
    assert.ok(entry,'motor versionado está no cache do PWA');
    assert.equal(await page.evaluate(()=>Boolean(window.appTuner)),false,'instalar o cache não executa o motor');
    await context.setOffline(true);
    await enter(page);
    assert.equal(await page.evaluate(()=>Boolean(window.appTuner)),false);
    await clickTuner(page);
    await page.locator('#tuner-panel.is-listening').waitFor();
    assert.deepEqual(await page.evaluate(()=>pilot.calls),[{gesture:true,engineReady:false}],'mesmo toque original solicita microfone antes de carregar motor');
    assert.equal(await page.locator('[data-tuner-string]').count(),6);
    await page.locator('#tuner-instrument').selectOption('violin');
    assert.equal(await page.locator('[data-tuner-string]').count(),4);
    await page.locator('#tuner-microphone').click();
    assert.equal(await page.evaluate(()=>pilot.stops),1,'pausar libera o microfone');
    await page.locator('#tuner-microphone').click();
    await page.locator('#tuner-panel.is-listening').waitFor();
    await page.evaluate(()=>closeModal());
    assert.equal(await page.evaluate(()=>pilot.stops),2,'fechar libera o microfone');
    assert.deepEqual(errors,[]);
  }finally{await offline.context.close();}

  const shared=await fixture(browser);
  try{
    const {page,requests,errors}=shared;
    await enter(page);
    assert.ok(await page.evaluate(()=>eventInviteRoles().includes('Violino')),'funções de convite independem do motor');
    await page.evaluate(()=>{
      musicas.push({id:'tuner-scroll',title:'Rolagem de teste',key:'A',blocos:[{l:'Verso',c:'A D A'}]});openDetail('tuner-scroll');
    });
    assert.deepEqual(requests,[],'abrir música não carrega afinador');
    await page.locator('#btn-smart-scroll').click();
    await page.waitForFunction(()=>smartScrollController.isActive());
    await page.locator('#btn-smart-scroll').click();
    await page.evaluate(()=>closeDetail());
    await clickTuner(page);
    await page.locator('#tuner-panel.is-listening').waitFor();
    assert.equal(requests.length,1,'Afinador e Rolagem inteligente usam o mesmo download');
    assert.equal(await page.evaluate(()=>pilot.calls.length),2,'uma captura por ferramenta');
    assert.deepEqual(errors,[]);
  }finally{await shared.context.close();}

  const failure=await fixture(browser);
  try{
    const {page,errors}=failure;
    let abort=true;
    await page.route('**/js/tuner.js?*',route=>abort?route.abort():route.continue());
    await enter(page);
    await clickTuner(page);
    await page.waitForFunction(()=>pilot.stops===1&&!document.querySelector('#tuner-microphone').disabled);
    abort=false;
    await page.evaluate(()=>{pilot.blockCapture=true;});
    await page.locator('#tuner-microphone').click();
    await page.waitForFunction(()=>Boolean(pilot.pending));
    await page.evaluate(()=>{closeModal();pilot.pending();});
    await page.waitForFunction(()=>pilot.stops===2);
    await page.evaluate(()=>{pilot.blockCapture=false;});
    await clickTuner(page);
    await page.locator('#tuner-panel.is-listening').waitFor();
    assert.deepEqual(errors,[]);
  }finally{await failure.context.close();}
  const native=await fixture(browser,{nativeAudio:true});
  try{
    const {page,errors}=native;
    await enter(page);
    await clickTuner(page);
    await page.locator('#tuner-panel.is-listening').waitFor();
    assert.equal(await page.evaluate(()=>tunerController.isRunning()),true,'Web Audio real com dispositivo de teste');
    await page.evaluate(()=>closeModal());
    assert.equal(await page.evaluate(()=>tunerController.isRunning()),false);
    assert.deepEqual(errors,[]);
  }finally{await native.context.close();}
  console.log('tuner-on-demand: OK (primeiro toque offline, permissões, liberação, nova tentativa e compartilhamento com Rolagem inteligente)');
}

(async()=>{
  let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
    if(before)await benchmark(browser);else await regression(browser);
  }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
