const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const server=http.createServer((req,res)=>{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(pathname.startsWith('/api/')){res.writeHead(200,{'Content-Type':'application/json'}).end('{"enabled":false}');return;}
  const file=path.resolve(root,pathname==='/'?'index.html':pathname.slice(1));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return;}
  const types={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json'};
  res.writeHead(200,{'Content-Type':`${types[path.extname(file)]||'application/octet-stream'}; charset=utf-8`});fs.createReadStream(file).pipe(res);
});
(async()=>{
  let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const executablePath=['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(fs.existsSync);
    browser=await chromium.launch({headless:true,executablePath});
    const context=await browser.newContext({viewport:{width:390,height:844}});
    const origin=`http://127.0.0.1:${server.address().port}`;
    await context.addInitScript(base=>{window.SIMPLIFICANDO_CIFRAS_CONFIG={API_BASE_URL:base};},origin);
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/,route=>route.abort());
    const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
    const requests=[];
    page.on('request',request=>{if(/\/(?:import-library|export-library)\.js(?:\?|$)/.test(request.url()))requests.push(new URL(request.url()).pathname);});
    await page.goto(origin,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    assert.ok((await page.reload({waitUntil:'domcontentloaded'})).fromServiceWorker(),'reabre o PWA sem rede');
    await page.waitForFunction(()=>loginGateAuthReady);
    const guest=page.getByText('Continuar sem login',{exact:true});
    if(await guest.isVisible())await guest.click();
    await page.evaluate(()=>openLibrarySync());
    await page.locator('.sync-advanced summary').click();
    assert.equal(await page.getByText('Exportar Backup do Perfil',{exact:true}).isVisible(),true);
    assert.equal(await page.evaluate(()=>document.querySelector('button[onclick="selectLibraryBackup()"]')?.nextElementSibling?.textContent),'Exportar Backup do Perfil','exportação logo abaixo da importação');
    assert.equal(await page.getByText('Recuperar versões',{exact:true}).count(),0);
    const fixture=await page.evaluate(async()=>{
      const original=songModel.create({id:'backup-ui-original',title:'Teste <img src=x onerror=alert(1)>',key:'D',blocos:[{c:'D A'}]});
      const inserted=await commitSongs([...musicas,{...original,key:'E'}],{sync:false});
      const edited=await commitSongs(musicas.map(song=>song.id===original.id?original:song),{sync:false});
      return {
        recovered:inserted&&edited&&libraryRecovery.list('guest').some(item=>item.song.id===original.id&&item.song.key==='E'),
        backup:{formato:'simplificando-cifras-exportacao',versao:3,escopo:{ownerId:'guest'},origens:{sessaoAtual:{musicas:[{...original,key:'C'},songModel.create({id:'backup-ui-new',title:'Nova do backup',key:'G',blocos:[{c:'G D'}]})],medleys:[],configuracoes:{theme:'dark'}}}}
      };
    });
    assert.equal(fixture.recovered,true,'recuperação automática funciona offline antes dos módulos de arquivo');
    assert.deepEqual(requests,[],'nem editar música nem abrir Backup carrega os módulos de arquivo');
    const chooser=page.waitForEvent('filechooser');
    await page.getByText('Importar Backup de Perfil',{exact:true}).click();
    const input=await chooser;
    assert.deepEqual(requests,[],'a seleção nativa não espera pelo importador');
    await input.setFiles({name:'backup-seguro.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture.backup))});
    await page.waitForFunction(()=>musicas.some(s=>s.id==='backup-ui-new'));
    assert.deepEqual(requests,['/js/import-library.js'],'a importação não depende de carregar o exportador');
    assert.equal(await page.locator('#modal-body img').count(),0,'títulos do backup não executam HTML');
    assert.equal(await page.locator('[data-restore-song]').count(),0,'sem seleção manual');
    const after=await page.evaluate(()=>musicas.filter(song=>String(song.id).startsWith('backup-ui')||song.title.includes('cópia recuperada')).map(song=>({id:song.id,key:song.key,title:song.title})));
    assert.equal(after.find(song=>song.id==='backup-ui-original').key,'D');
    assert.equal(after.some(song=>song.id==='backup-ui-new'),true);
    assert.equal(after.some(song=>song.key==='C'&&song.title.includes('cópia recuperada')),true);
    const count=await page.evaluate(()=>musicas.length);await page.evaluate(payload=>importProfileBackup(JSON.stringify(payload)),fixture.backup);assert.equal(await page.evaluate(()=>musicas.length),count,'reimportação não duplica músicas');
    const additions=await page.evaluate(async()=>{
      storage.set('sc_settings_v3',{theme:'dark'});storage.set('sc_favorites_v2',['backup-ui-original']);
      const oldEvents=JSON.stringify(setlists),backup={formato:'simplificando-cifras-exportacao',versao:3,origens:{sessaoAtual:{musicas:[musicas.find(s=>s.id==='backup-ui-new')],perfil:{name:'Nome recuperado',location:'São Paulo, SP',instruments:['Vocalista','Guitarrista'],avatarUrl:'data:image/png;base64,aGVsbG8='},favoritos:['backup-ui-new'],medleys:[{musicTitle:'Nova do backup',musicId:'backup-ui-new',blocoIdx:0,label:'Intro',chords:'G D',key:'G',capo:0}],configuracoes:{theme:'light',language:'es'},eventos:[{id:'nao-importar'}]}}};
      await importProfileBackup(JSON.stringify(backup));const first=medleyBlocos.length;await importProfileBackup(JSON.stringify(backup));
      return {theme:loadAppSettings().theme,language:loadAppSettings().language,name:accountProfile().name,location:accountProfile().location,instruments:accountProfile().instruments,favorites:storage.get('sc_favorites_v2',[]),medleys:medleyBlocos.length,first,events:JSON.stringify(setlists)===oldEvents};
    });
    assert.equal(additions.theme,'dark','preferência atual não é substituída');assert.equal(additions.language,'es');assert.equal(additions.name,'Nome recuperado');assert.deepEqual(additions.favorites,['backup-ui-original','backup-ui-new']);assert.equal(additions.medleys,additions.first);assert.equal(additions.events,true);
    await page.evaluate(()=>{storage.set('sc_settings_v3',{...loadAppSettings(),language:'pt-BR'});applyAppSettings();});
    assert.equal(additions.location,'São Paulo, SP');assert.deepEqual(additions.instruments,['Vocal','Guitarra'],'nomes antigos passam para os novos');

    assert.equal(await page.evaluate(()=>typeof window.openLibraryRecovery),'undefined','fluxo removido do app');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'interface sem transbordamento no celular');

    // A simulated quota failure must leave the editor open, without success or mutation.
    await page.evaluate(()=>{
      closeModal();openAddMusica();
      const original=Storage.prototype.setItem;
      window.restoreStorage=()=>{Storage.prototype.setItem=original;};
      Storage.prototype.setItem=function(key,value){if(key==='sc_songs_v1')throw new DOMException('quota','QuotaExceededError');return original.call(this,key,value);};
    });
    await page.locator('#fm-title').fill('Não pode confirmar salvamento');await page.locator('#fm-blocos').fill('C G');
    await page.getByText('Adicionar',{exact:true}).click();
    assert.equal(await page.locator('#fm-title').isVisible(),true);
    assert.match(await page.locator('#toast').innerText(),/Não foi possível salvar/);
    assert.equal(await page.evaluate(()=>musicas.some(song=>song.title==='Não pode confirmar salvamento')),false);
    await page.evaluate(()=>restoreStorage());
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>{closeModal();openLibrarySync();});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'interface sem transbordamento no desktop');
    const advanced=page.locator('.sync-advanced');
    if(await advanced.getAttribute('open')===null)await advanced.locator('summary').click();
    assert.deepEqual(requests,['/js/import-library.js'],'exportador não carrega quando o usuário só importa');
    const downloadPromise=page.waitForEvent('download');
    page.once('dialog',dialog=>dialog.dismiss());
    await page.getByText('Exportar Backup do Perfil',{exact:true}).click();
    const download=await downloadPromise;assert.match(download.suggestedFilename(),/^roudy-biblioteca-.*\.json$/);
    const content=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
    assert.equal(content.versao,3);assert.equal(content.escopo.tipo,'visitante');assert.equal(content.origens.armazenamentoUsuario,undefined);assert.equal(content.origens.sessaoAtual.eventos,undefined);
    assert.deepEqual(requests,['/js/import-library.js','/js/export-library.js']);
    assert.deepEqual(errors,[]);
    console.log('backup-ui.test.js: OK (offline, carregamento por ação, download, seleção, cópia, recuperação, XSS e quota)');
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
