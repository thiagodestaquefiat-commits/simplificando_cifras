const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const mime = { '.html':'text/html', '.js':'application/javascript', '.css':'text/css', '.svg':'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const file = path.resolve(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)));
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry:false })?.isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type':(mime[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8' });
  fs.createReadStream(file).pipe(res);
});

async function assertIcons(page, ids, label) {
  const checked = await page.locator(ids.map(id => '#' + id).join(',')).evaluateAll(buttons => buttons.map(button => {
    const svg = button.querySelector('svg'), rect = svg.getBoundingClientRect();
    const segment = [...svg.children].find(node => getComputedStyle(node).display !== 'none');
    const style = segment && getComputedStyle(segment);
    const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { id:button.id, shown:rect.width >= 18 && rect.height >= 18 && getComputedStyle(svg).visibility === 'visible',
      painted:!!style && (style.fill !== 'none' || style.stroke !== 'none'), touchable:button.contains(top) };
  }));
  assert.equal(checked.length, ids.length, label);
  for (const icon of checked) assert.ok(icon.shown && icon.painted && icon.touchable, `${label}: ${JSON.stringify(icon)}`);
}

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ headless:true, executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe' });
    for (const width of [320, 390]) {
      const context = await browser.newContext({ viewport:{ width, height:720 }, deviceScaleFactor:2, isMobile:true, hasTouch:true, serviceWorkers:'block' });
      const page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', route => route.fulfill({ json:{ enabled:false, songs:[], results:[] } }));
      await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ body:'', contentType:'text/css' }));
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      await page.getByRole('button',{name:'Continuar sem login'}).click();
      await page.evaluate(() => {
        const song = (id,title) => songModel.create({id,title,key:'C',artist:'Banda de teste',blocos:[{l:'Canção de teste',c:'C G Am F'}]});
        musicas = [song(1,'Música de outro ID'),song('01','Azusa')];
        const item = (id,songId,title,order) => ({id,songId,order,shared:eventEditFromSong(eventSongCopy(song(songId,title)))});
        setlists = [eventModel.create({id:'ensaio',title:'Ensaio de teste',date:'2099-01-01',leaderId:appCurrentUser.id,members:[appCurrentUser],
          repertoire:[item('ver-a','01','Azusa — arranjo A',0),{id:'falta',songId:'inexistente',order:1},item('ver-b','01','Azusa — arranjo B',2),item('so-evento','so-evento','Música só do evento',3)]})];
        renderSetlists(); renderMusicas();
      });
      const tabs = ['tab-musicas','tab-search','tab-setlists','tab-medley'];
      const header = ['event-chat-fab','event-notification-button','event-more-button'];
      const study = page.locator('#view-detail'), event = page.locator('#view-sd'), search = page.locator('#roudy-search');
      await assertIcons(page,tabs,'barra inicial');
      await page.locator('#tab-setlists').tap();
      await assertIcons(page,['user-invitations-button','events-more-action'],'ações no topo da lista de Eventos');
      await page.getByRole('button',{name:/Ensaio de teste/}).click();
      await assertIcons(page,header,'topo do evento');
      await page.locator('[data-repertoire-item-id="ver-b"]').tap({position:{x:18,y:22}});
      await study.waitFor();
      assert.equal(await page.locator('#detail-title').textContent(),'Azusa — arranjo B','abre o item clicado mesmo com outro arranjo do mesmo ID');
      await page.evaluate(() => {
        const current=findEvent('ensaio'), order=['ver-b','ver-a','so-evento','falta'];
        setlists=[eventModel.create({...current,repertoire:current.repertoire.map(item=>({...item,order:order.indexOf(item.id)}))})];
        renderSetlists();
      });
      assert.equal(await page.evaluate(()=>navigationContext.get().itemIds[navigationContext.get().currentIndex]),'ver-b','o sync mantém o item exato');
      await page.locator('#btn-next-song').click();
      assert.equal(await page.locator('#detail-title').textContent(),'Azusa — arranjo A','próxima usa a nova ordem e o ID do item');
      await page.locator('#study-back-button').tap();
      await study.waitFor({state:'hidden'});
      await event.waitFor();
      await assertIcons(page,header,'topo após voltar do Estudo');
      assert.equal(await page.evaluate(() => {
        const bell=document.querySelector('#event-notification-button svg');
        renderEventNoticeButton(findEvent('ensaio'));
        return bell===document.querySelector('#event-notification-button svg');
      }),true,'atualizar notificações não substitui o SVG');
      await context.setOffline(true);
      await page.locator('[data-repertoire-item-id="so-evento"]').tap({position:{x:18,y:22}});
      await study.waitFor();
      assert.equal(await page.locator('#detail-title').textContent(),'Música só do evento','a cópia do evento abre sem internet e sem existir na biblioteca');
      assert.equal(await page.evaluate(()=>detailEventContext?.itemId),'so-evento');
      await page.locator('#study-back-button').tap();
      await study.waitFor({state:'hidden'});
      await context.setOffline(false);
      await page.getByRole('button',{name:'Voltar para Escalas'}).tap();
      await assertIcons(page,tabs,'barra após voltar do evento');
      await assertIcons(page,['user-invitations-button','events-more-action'],'ações da lista após voltar');
      await page.locator('#tab-search').tap();
      await search.waitFor();
      await page.getByRole('button',{name:'Explorar músicas'}).click();
      await page.locator('#roudy-search-input').fill('Azusa');
      const result = page.locator('.roudy-search-song-open').filter({hasText:'Azusa'});
      await result.tap();
      await study.waitFor();
      assert.equal(await page.locator('#detail-title').textContent(),'Azusa');
      assert.equal(await page.evaluate(()=>currentDetailId),'01','não confunde IDs numéricos e textuais parecidos');
      assert.equal(await event.isVisible(),false,'não abre nem deixa evento por baixo da busca');
      await page.locator('#study-back-button').tap();
      await search.waitFor();
      assert.equal(await page.locator('#roudy-search-input').inputValue(),'Azusa');
      assert.equal(await result.isVisible(),true,'voltar restaura o resultado, não apenas a aba');
      assert.equal(await page.evaluate(()=>document.activeElement?.id==='roudy-search-input'),false,'voltar não reabre o teclado');
      await assertIcons(page,tabs,'barra ao voltar para Buscar');
      await result.click();
      await study.waitFor();
      await page.goBack();
      await search.waitFor();
      assert.equal(await study.isVisible(),false,'voltar do navegador também restaura Buscar');
      await page.locator('.roudy-search-cancel').click();
      const recommendation = search.getByRole('button',{ name:/Música só do evento/ });
      await recommendation.click();
      assert.equal(await page.locator('#detail-title').textContent(),'Música só do evento');
      assert.equal(await event.isVisible(),false,'sugestão abre a cópia do evento sem abrir a tela do evento');
      await page.locator('#study-back-button').click();
      await recommendation.waitFor();
      assert.deepEqual(errors,[]);
      await context.close();
    }
    console.log('mobile-navigation-origins-ui: OK (320/390 px, ícones, itens com mesmo ID, ordem, Busca, voltar e histórico)');
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
