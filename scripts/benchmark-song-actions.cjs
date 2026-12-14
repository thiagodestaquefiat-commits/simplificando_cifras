// Mede ações na interface real: Chrome móvel simulado, CPU 4×, PWA já em cache e rede desligada.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "..");
const mime = { ".html":"text/html; charset=utf-8", ".css":"text/css", ".js":"text/javascript", ".svg":"image/svg+xml", ".png":"image/png", ".webp":"image/webp", ".jpg":"image/jpeg", ".wav":"audio/wav", ".webmanifest":"application/manifest+json" };
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  if (pathname.startsWith("/api/")) return response.writeHead(200, {"Content-Type":"application/json"}).end('{"enabled":false}');
  const file = path.resolve(root, pathname === "/" ? "index.html" : pathname.slice(1));
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, {throwIfNoEntry:false})?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, {"Content-Type":mime[path.extname(file)]||"application/octet-stream"});
  fs.createReadStream(file).pipe(response);
});
const cpu=4, runs=Number(process.env.ROUDY_BENCH_RUNS||5);
const median=values=>{const s=[...values].sort((a,b)=>a-b),i=Math.floor(s.length/2);return s.length%2?s[i]:(s[i-1]+s[i])/2;};

async function measure(browser, origin) {
  const context=await browser.newContext({ viewport:{ width:390,height:844 }, isMobile:true,hasTouch:true,deviceScaleFactor:2,reducedMotion:"reduce" });
  try {
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route=>route.abort());
    await context.addInitScript(({base,detailed})=>{
      window.SIMPLIFICANDO_CIFRAS_CONFIG={API_BASE_URL:base};
      window.__roudyDetailedBenchmark=detailed;
    },{base:origin,detailed:process.env.ROUDY_BENCH_PHASES==="1"});
    const page=await context.newPage(), errors=[];
    page.on("pageerror", error=>errors.push(error.message));
    const cdp=await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate",{rate:cpu});
    await page.goto(origin);
    await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    assert.ok((await page.reload({waitUntil:"domcontentloaded"})).fromServiceWorker());
    await page.waitForFunction(()=>loginGateAuthReady);
    const guest=page.getByRole("button",{name:"Continuar sem login"});
    if(await guest.isVisible()) await guest.click();
    const result=await page.evaluate(async verify=>{
      const text = Array.from({length:36},(_,section)=>`[Verso ${section+1}]\n`+Array.from({length:6},(_,line)=>
        ["C       G        Am       F", "Dm       Em        G       C"][line%2]+"\nDe manhã eu abro a janela e canto com toda a cidade.").join("\n")).join("\n\n");
      const songs=Array.from({length:14},(_,i)=>({id:`bench-${i}`,title:`Cifra longa ${i+1}`,artist:"Importação de teste",key:"C",instrumento:"guitar",
        blocos:[{l:"Entrada",c:"C G Am F Dm Em"}],fullChordSheet:{content:text,sections:[],format:"text",sourceType:"manual"}}));
      musicas=songs;
      const entry=eventModel.create({id:"bench-stage",title:"Escala de teste",leaderId:appCurrentUser.id,members:[{...appCurrentUser,role:"Liderança"}],
        repertoire:songs.map((song,i)=>({id:`bench-item-${i}`,songId:song.id,order:i,shared:{key:"C",songData:song},personalEdits:{}}))});
      setlists=[entry];
      let stats=null;
      const phases=["renderFullChordSheet","detectSheetShiftToSummary","renderDetail","renderChordStrip","updateStagePresentation","updateStageQuickList","eventSongVariant","normalizeStageLyricCase"];
      if(window.__roudyDetailedBenchmark)phases.push("openDetail","renderContextualHomeCard","flushDetailAutoSave","stopAutoScroll","updateStageScrollState","measureStageHeader","renderSongReviewControl");
      for(const name of phases) {
        const original=window[name];
        window[name]=function(...args){
          if(!stats)return original.apply(this,args);
          const begin=performance.now();
          try{return original.apply(this,args);}finally{
            const value=stats[name]??=({calls:0,ms:0});
            value.calls++;value.ms+=performance.now()-begin;
          }
        };
      }
      const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const action=async fn=>{
        await frames();
        stats={};const begin=performance.now();fn();const syncMs=performance.now()-begin;
        const phases=stats;stats=null;
        await frames();
        return {syncMs:Math.round(syncMs),paintProxyMs:Math.round(performance.now()-begin),phases};
      };
      const open=await action(()=>openDetail("bench-0"));
      if(!document.querySelector(".song-page-combined[data-mounted] .chord-pair"))throw Error("Cifra longa não abriu");
      const transpose=await action(()=>window.transpose(2));
      if(document.getElementById("transposed-key").textContent!=="D"||document.querySelector(".song-page-combined [data-smart-chord-token]")?.dataset.smartChordToken!=="D")throw Error("A cifra não mudou de tom");
      const saved=await saveDetailChanges({quiet:true});
      if(!saved?.ok||musicas[0].playbackSettings?.semitones!==2)throw Error("Mudança de tom não persistiu offline");
      openDetailFromPlaylist(entry.id,0);
      setSongPage(0,{animate:false});
      await enterStageMode();
      const stage=await action(()=>document.getElementById("stage-next").click());
      if(!stageMode||currentDetailId!=="bench-1"||document.getElementById("stage-next-title").textContent!=="Cifra longa 3")throw Error("O próximo item do Ao Vivo não abriu corretamente");
      if(verify&&document.querySelector("#stage-quick-list .stage-quick-row"))throw Error("A lista foi montada antes da hora");
      openStageQuickPanel();
      if(document.querySelectorAll("#stage-quick-list .stage-quick-row").length!==14)throw Error("A lista rápida não foi montada");
      if(verify){
        const view=document.getElementById("view-detail"),header=document.getElementById("stage-performance-header");
        if(!document.querySelector("#stage-quick-list .current").textContent.includes("Cifra longa 2"))throw Error("Repertório marcou a música errada");
        closeStageQuickPanel();
        view.scrollTop=350;
        if(view.scrollTop<300)throw Error("O cenário precisa partir da cifra rolada");
        document.getElementById("stage-prev").click();
        await frames();
        if(currentDetailId!=="bench-0"||view.scrollTop!==0)throw Error("A troca pela anterior deve começar no topo");
        const reserved=parseFloat(view.style.getPropertyValue("--stage-header-height"));
        if(!Number.isFinite(reserved)||Math.abs(reserved-Math.ceil(header.getBoundingClientRect().height))>1)throw Error("A cifra não reservou a altura atual do cabeçalho");
        startAutoScroll();
        document.getElementById("stage-next").click();
        if(currentDetailId!=="bench-1"||scrollTimer===null)throw Error("A troca interrompeu a rolagem automática no Ao Vivo");
        pauseAutoScroll();
      }
      return {open,transpose,stage,fixture:{characters:text.length,lines:text.split("\n").length,songs:songs.length}};
    },process.env.ROUDY_BENCH_VERIFY==="1");
    assert.deepEqual(errors,[]);
    return result;
  } finally { await context.close(); }
}

(async()=>{
  let browser;
  try {
    if(!Number.isInteger(runs)||runs<1||runs>20)throw Error("Use entre 1 e 20 amostras");
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE||undefined});
    const origin=`http://127.0.0.1:${server.address().port}`,samples=[];
    for(let i=0;i<runs;i++)samples.push(await measure(browser,origin));
    const summary={};
    for(const flow of ["open","transpose","stage"]){
      const values=samples.map(sample=>sample[flow]), names=new Set(values.flatMap(v=>Object.keys(v.phases)));
      const phases=Object.fromEntries([...names].map(name=>[name,{calls:median(values.map(v=>v.phases[name]?.calls||0)),ms:Math.round(median(values.map(v=>v.phases[name]?.ms||0)))}]));
      summary[flow]={syncMs:median(values.map(v=>v.syncMs)),paintProxyMs:median(values.map(v=>v.paintProxyMs)),phases};
    }
    const output={cpu,runs,browser:browser.version(),network:"offline",fixture:samples[0].fixture,summary,samples};
    if(process.env.ROUDY_BENCH_OUTPUT)fs.writeFileSync(process.env.ROUDY_BENCH_OUTPUT,JSON.stringify(output,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify({fixture:output.fixture,summary}));
  }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
