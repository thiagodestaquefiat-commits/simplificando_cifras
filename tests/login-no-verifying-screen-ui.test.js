const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const types={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.webp':'image/webp'};
const server=http.createServer((req,res)=>{const pathname=new URL(req.url,'http://localhost').pathname,file=path.resolve(root,pathname==='/'?'index.html':decodeURIComponent(pathname.slice(1)));if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return res.writeHead(404).end();res.writeHead(200,{'Content-Type':(types[path.extname(file)]||'application/octet-stream')+'; charset=utf-8'});fs.createReadStream(file).pipe(res)});
// Garante que a tela "Verificando sua sessão…" não aparece mais:
// com login salvo o app abre direto; sem login salvo o login já aparece pronto; só o retorno do login (?code=) espera.
(async()=>{let browser;try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}/`;
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const open=async(savedSession,query='')=>{
    const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),page=await context.newPage(),portraits=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{if(request.url().includes('/assets/login/'))portraits.push(request.url());});
    await page.route('https://fonts.googleapis.com/**',route=>route.fulfill({contentType:'text/css',body:''}));
    // A configuração do login nunca responde: simula backend lento/dormindo, o pior caso da antiga tela de espera.
    await page.route('**/api/**',()=>{});
    if(savedSession)await page.addInitScript(()=>{localStorage.setItem('sb-teste-auth-token',JSON.stringify({access_token:'token',user:{id:'user-1'},expires_at:Math.floor(Date.now()/1000)+3600}));});
    await page.goto(base+query,{waitUntil:'domcontentloaded'});
    await page.waitForTimeout(600);
    return {context,page,portraits,errors};
  };
  // 1) Sem login salvo: o login aparece na hora, sem o texto de verificação, mesmo com o backend parado.
  let run=await open(false);
  assert.equal(await run.page.evaluate(()=>loginGateAuthReady),false,'a autenticação segue pendente no teste');
  assert.equal(await run.page.locator('#login-gate').isVisible(),true,'sem login salvo, a tela de acesso aparece');
  assert.equal(await run.page.locator('#login-gate-actions').isVisible(),true,'botões de entrar aparecem sem esperar a verificação');
  assert.equal(await run.page.locator('#login-gate-status').isVisible(),false,'sem texto "Verificando sua sessão…"');
  assert.deepEqual(run.errors,[]);
  await run.context.close();
  // 2) Com login salvo: o app abre direto, sem a tela e sem baixar as fotos dela.
  run=await open(true);
  assert.equal(await run.page.evaluate(()=>loginGateAuthReady),false,'a autenticação segue pendente no teste');
  assert.equal(await run.page.locator('#login-gate').isVisible(),false,'com login salvo, a tela de acesso não aparece');
  assert.equal(await run.page.getByText('Verificando sua sessão').count()===0||!(await run.page.getByText('Verificando sua sessão').first().isVisible()),true,'a verificação não aparece');
  assert.deepEqual(run.portraits,[],'as fotos da tela de acesso não são baixadas');
  assert.deepEqual(run.errors,[]);
  await run.context.close();
  // 3) Se a sessão salva deixar de valer, o login volta (renderização com autenticação pronta).
  run=await open(true);
  await run.page.evaluate(()=>{loginGateAuthReady=true;renderLoginGate({authenticated:false});});
  assert.equal(await run.page.locator('#login-gate').isVisible(),true,'sessão inválida mostra o login');
  assert.equal(await run.page.locator('#login-gate-actions').isVisible(),true);
  await run.context.close();
  // 4) Voltando do login (?code=), a espera continua para não piscar o login no meio da troca do código.
  run=await open(false,'?code=abc');
  assert.equal(await run.page.locator('#login-gate-status').isVisible(),true,'retorno do login mantém a espera');
  assert.equal(await run.page.locator('#login-gate-actions').isVisible(),false);
  await run.context.close();
  console.log('login-no-verifying-screen-ui.test.js: OK');
}catch(error){console.error(error);process.exitCode=1;}finally{if(browser)await browser.close();server.close();}})();
