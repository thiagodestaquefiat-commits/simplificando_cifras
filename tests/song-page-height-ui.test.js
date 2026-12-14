const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const types = {'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'};
const server = http.createServer((request,response)=>{
  const url=new URL(request.url,'http://localhost');
  if(url.pathname==='/api/auth/config')return response.writeHead(200,{'Content-Type':'application/json'}).end('{"enabled":false}');
  const file=path.resolve(root,url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1)));
  if(!file.startsWith(root+path.sep)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile())return response.writeHead(404).end();
  response.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});
  if(url.searchParams.has('engine-legacy')&&file===path.join(root,'index.html')){
    return response.end(fs.readFileSync(file,'utf8').replace('@supports (contain:size){','@supports (contain:roudy-unsupported){'));
  }
  fs.createReadStream(file).pipe(response);
});

async function fixture(browser,legacy){
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:legacy?'block':'allow'});
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/,route=>route.abort());
  await context.addInitScript(legacy=>{
    if(legacy){const supports=CSS.supports.bind(CSS);CSS.supports=(...args)=>args[0]==='contain'&&args[1]==='size'?false:supports(...args);}
    window.heightReads=0;
    const descriptor=Object.getOwnPropertyDescriptor(Element.prototype,'scrollHeight');
    Object.defineProperty(Element.prototype,'scrollHeight',{...descriptor,get(){
      if(this.classList.contains('song-page'))window.heightReads++;
      return descriptor.get.call(this);
    }});
  },legacy);
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const home=`http://127.0.0.1:${server.address().port}/${legacy?'?engine-legacy=1':''}`;
  const enter=async()=>{
    await page.waitForFunction(()=>loginGateAuthReady);
    const guest=page.getByRole('button',{name:'Continuar sem login'});
    if(await guest.isVisible())await guest.click();
  };
  try{
    await page.goto(home);await enter();
    if(!legacy)await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
    await page.evaluate(async()=>{
      const title='Música da escala em cache',id='cifra-altura-local';
      const song=songModel.create({id,title,key:'C',blocos:[{l:'Verso de teste',c:'C G Am F'}],fullChordSheet:{content:Array.from({length:15},(_,i)=>`[Parte ${i+1}]\nC G Am F\nLetra do ensaio ${i+1}`).join('\n\n')}});
      const event=eventModel.create({id:'altura-evento',title:'Escala para o teste',date:'2099-01-01',members:[appCurrentUser],leaderId:appCurrentUser.id,repertoire:[{id:'primeira-cifra',songId:id,shared:eventEditFromSong(eventSongCopy(song))}]});
      await commitEvents([event]);
    });
    if(!legacy){
      await context.setOffline(true);await page.reload({waitUntil:'domcontentloaded'});await enter();
      assert.ok(await page.evaluate(()=>findEvent('altura-evento')),'a escala permanece disponível após reabrir sem rede');
      assert.equal(await page.evaluate(()=>navigator.onLine),false);
    }
    await page.evaluate(()=>{switchTab('setlists');openSD('altura-evento');});
    await page.locator('[data-repertoire-item-id="primeira-cifra"]').click();
    assert.equal(await page.locator('#detail-title').textContent(),'Música da escala em cache');
    assert.equal(await page.evaluate(()=>nativeSongPageHeight),!legacy);
    await page.evaluate(()=>setSongPage(1,{animate:false}));
    const track=page.locator('#detail-content .song-page-track');
    const startingHeight=await track.evaluate(element=>element.getBoundingClientRect().height);
    await page.evaluate(()=>{
      const neighbor=mountSongPage(0),spacer=document.createElement('div');
      spacer.id='heightTestSpacer';spacer.style.height='2200px';neighbor.append(spacer);
    });
    assert.equal(await track.evaluate(element=>element.getBoundingClientRect().height),startingHeight,'a vizinha mais longa não aumenta o scroll da página atual');
    if(!legacy){
      await track.evaluate(element=>element.classList.add('is-dragging'));
      await track.locator('[data-page-index="0"]').evaluate(node=>{
        if(getComputedStyle(node).visibility!=='visible'||getComputedStyle(node).overflowY!=='visible')throw new Error('Cifra vizinha precisa aparecer no deslize');
      });
      await track.evaluate(element=>element.classList.remove('is-dragging'));
    }
    await page.evaluate(()=>setSongPage(0,{animate:false}));
    const withSpacer=await track.evaluate(element=>element.getBoundingClientRect().height);
    assert.ok(withSpacer>2200,'ao virar, a página longa fica toda acessível');
    await page.locator('#heightTestSpacer').evaluate(node=>node.remove());
    await page.waitForFunction(limit=>document.querySelector('.song-page-track').getBoundingClientRect().height<limit,withSpacer-1900);
    await page.evaluate(()=>setSongPage(1,{animate:false}));
    assert.equal(await track.evaluate(element=>element.getBoundingClientRect().height),startingHeight,'voltar à curta não deixa espaço extra');
    assert.equal(await track.evaluate(element=>Boolean(element.style.height)),legacy,'só o modo de compatibilidade escreve altura em JavaScript');
    const reads=await page.evaluate(()=>heightReads);
    assert.ok(legacy?reads>0:reads===0,`leituras de scrollHeight da página: ${reads}`);
    await page.evaluate(()=>{document.getElementById('detail-title').textContent='Título musical longo '.repeat(15);});
    await page.waitForFunction(()=>document.getElementById('detail-title').classList.contains('has-marquee'));
    await page.evaluate(()=>{document.getElementById('detail-title').textContent='Curta';});
    await page.waitForFunction(()=>!document.getElementById('detail-title').classList.contains('has-marquee'));
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

(async()=>{
  let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
    await fixture(browser,false);
    await fixture(browser,true);
    console.log('song-page-height: OK (altura nativa, páginas de tamanhos diferentes, deslize, reabertura offline e compatibilidade)');
  }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
