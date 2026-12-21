// Home e Escalas num Galaxy com o app por baixo das barras: topo e barra Home/Buscar precisam aparecer.
// Num celular comum (janela já sem as barras) o visual não pode mudar.
const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml'};
const server=http.createServer((q,r)=>{const n=new URL(q.url,'http://x').pathname,f=path.resolve(root,n==='/'?'index.html':decodeURIComponent(n.slice(1)));if(!f.startsWith(root+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile())return r.writeHead(404).end();r.setHeader('Content-Type',types[path.extname(f)]||'application/octet-stream');fs.createReadStream(f).pipe(r)});
(async()=>{let browser;try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await chromium.launch({headless:true});
  for(const [height,affected] of [[853,true],[778,false]]){
    const context=await browser.newContext({viewport:{width:384,height},screen:{width:384,height:853},isMobile:true,hasTouch:true,serviceWorkers:'block',userAgent:'Mozilla/5.0 (Linux; Android 15; SM-A145M) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36'});
    const page=await context.newPage();await page.route(/^https?:\/\/(?!127\.0\.0\.1)/,route=>route.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.getByRole('button',{name:'Continuar sem login'}).click({timeout:15000});
    assert.equal(await page.evaluate(()=>document.documentElement.classList.contains('under-system-bars')),affected);
    for(const tab of ['musicas','setlists','medley']){
      await page.evaluate(tab=>switchTab(tab),tab);
      const box=await page.evaluate(()=>({bell:document.getElementById('user-invitations-button').getBoundingClientRect().top,tabs:document.getElementById('tab-musicas').getBoundingClientRect().bottom}));
      if(affected){assert.ok(box.bell>=28,`${tab}: sino abaixo da barra de status (${box.bell})`);assert.ok(box.tabs<=height-47,`${tab}: abas acima dos botões do Android (${box.tabs})`);}
      else assert.ok(box.tabs===height,'celular comum: abas no fim da tela, como antes');
    }
    await context.close();
  }
  console.log('safe-area-ui.test.js: OK');
}finally{await browser?.close();server.close()}})().catch(error=>{console.error(error);process.exitCode=1});
