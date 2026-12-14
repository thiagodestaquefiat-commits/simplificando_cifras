// Pedaleira no Ao Vivo, ouvir em sequência e busca direta (Thiago, 12/12/2026).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// 1) Busca: música encontrada entra direto, sem a tela "Confira a música".
{
  const html = read('index.html');
  const fn = html.slice(html.indexOf('function reviewSearchedSong'), html.indexOf('function reviewSearchedSong') + 1200);
  assert.match(fn, /return saveSearchedSongDirect\(model\)/, 'busca salva direto');
  assert.doesNotMatch(fn.split('\n')[0], /openAiDraft/, 'não abre mais a conferência');
  const direct = html.slice(html.indexOf('async function saveSearchedSongDirect'), html.indexOf('async function saveSearchedSongDirect') + 1200);
  assert.match(direct, /songRepository\.addOrReuse\(musicas,candidate\)/, 'sem duplicar música que já existe');
  assert.match(direct, /if\(!String\(draft\.title\|\|''\)\.trim\(\)\|\|!hasChords\)\{openAiDraft\(model,null\);return null;\}/, 'sem cifra aproveitável, abre o editor');
}

// 2) Busca: 3 pontinhos também para músicas salvas pela busca (menu com repertório e playlist).
{
  const ctx = { console }; ctx.window = ctx;
  vm.runInNewContext(read('js/song-search.js'), ctx);
  const songs = [{ id: 's1', title: 'Teu Amor', artist: 'Banda', searchIdentity: { provider: 'cifraclub', sourceId: 'teu-amor' } }];
  const service = ctx.songSearch.create({ owner: () => 'u', songs: () => songs, confirmed: () => true, client: {}, instrument: () => 'guitar', toSong: x => x, createSong: x => x, newId: () => 'n', persist: () => true, sync: async () => {}, remove: () => true, openSong() {}, openDraft() {} });
  assert.equal(service.songFor({ kind: 'external', title: 'Teu Amor', searchIdentity: { provider: 'cifraclub', sourceId: 'teu-amor' } }).id, 's1');
  assert.equal(service.songFor({ kind: 'external', title: 'Outra', searchIdentity: { provider: 'cifraclub', sourceId: 'outra' } }), null);
  const menu = read('js/search-menu.js');
  assert.match(menu, /service\(\)\.songFor\?\.\(item\)/, 'abre o menu da música salva');
  assert.match(menu, /more\.hidden=item\.kind!=='local'&&service\(\)\.state\(item\)==='new'/, 'só aparece depois de salva');
}

assert.match(read('js/event-chat.js'), /sharedSong\.data = full/, 'chat envia a música inteira');

// 3) Ouvir em sequência: terminou o vídeo, vai para o próximo louvor; botões próxima/anterior.
{
  const ui = read('js/youtube-player-ui.js');
  assert.match(ui, /event\.data === 0 && !global\.youtubePlayer\.getSegmentLoop\(\) && queue && queue\.availability\(\)\.canNext\) queue\.move\(1\)/);
  assert.match(ui, /setActionHandler\("nexttrack"/, 'botões do sistema (rádio, fone)');
  assert.match(read('index.html'), /youtubePlayerUI\.showSong\(m,\{autoplay:youtubeContinuePlayback\}\)/, 'o próximo já começa tocando');
}

// 4) Pedaleira no Ao Vivo (página real, celular simulado).
(async () => {
  const { chromium } = require('playwright');
  const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json' };
  const server = http.createServer((req, res) => { const p = decodeURIComponent(new URL(req.url, 'http://x').pathname); const f = path.resolve(root, p === '/' ? 'index.html' : p.slice(1)); if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return res.writeHead(404).end(); res.setHeader('Content-Type', types[path.extname(f)] || 'application/octet-stream'); fs.createReadStream(f).pipe(res); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 700 } });
    const page = await context.newPage();
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    const offline = await page.reload({ waitUntil: 'domcontentloaded' });
    assert.ok(offline?.fromServiceWorker(), 'o Ao Vivo pode abrir com o app em cache e sem rede');
    await page.waitForFunction(() => loginGateAuthReady);
    const guest = page.getByRole('button', { name: 'Continuar sem login' });
    if (await guest.isVisible()) await guest.click();
    const ids = await page.evaluate(() => musicas.slice(0, 2).map(s => s.id));
    assert.equal(ids.length, 2, 'biblioteca de exemplo com duas músicas');
    await page.evaluate(async ids => { navigationContext.setPlaylist('teste', ids, 0); openDetail(ids[0], { preserveNavigation: true }); await enterStageMode(); }, ids);
    await page.waitForTimeout(800);
    const state = () => page.evaluate(() => ({ stage: stageMode, id: String(currentDetailId), top: document.getElementById('view-detail').scrollTop, max: document.getElementById('view-detail').scrollHeight - document.getElementById('view-detail').clientHeight }));
    const before = await state();
    assert.equal(before.stage, true, 'Ao Vivo aberto');
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.keyboard.press('PageDown'); await page.waitForTimeout(700);
    const scrolled = await state();
    if (before.max > 20) assert.ok(scrolled.top > before.top, 'pedal desce a cifra');
    for (let i = 0; i < 40; i++) { const now = await state(); if (now.id !== String(ids[0])) break; await page.keyboard.press('ArrowRight'); await page.waitForTimeout(320); }
    assert.equal((await state()).id, String(ids[1]), 'no fim da cifra, pedal vai para a próxima música');
    await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(400);
    assert.equal((await state()).id, String(ids[0]), 'no começo, pedal de trás volta para a anterior');
    // Busca direta na página: entra na biblioteca e abre a música, sem a tela de conferência.
    await page.evaluate(() => { exitStageMode?.(); });
    const added = await page.evaluate(async () => {
      const before = musicas.length;
      const model = songFormat.fromLegacy({ ...musicas[0], id: 'busca-nova', title: 'Louvor da Busca', artist: 'Teste' });
      await reviewSearchedSong(model);
      return { before, after: musicas.length, open: String(currentDetailId), title: musicas.find(s => String(s.id) === String(currentDetailId))?.title, review: document.getElementById('modal-overlay')?.style.display === 'flex' && /Confira a música/.test(document.getElementById('modal-body')?.textContent || '') };
    });
    assert.equal(added.after, added.before + 1, 'entrou na biblioteca');
    assert.equal(added.title, 'Louvor da Busca', 'abriu a música salva');
    assert.equal(added.review, false, 'sem a tela "Confira a música"');
    // Chat da escala: a música vai inteira e quem recebe adiciona já com letra + cifra (caso do Fábio).
    const chat = await page.evaluate(async () => {
      const source = { ...musicas[0], id: 'origem-chat', title: 'Música do Chat', artist: 'Teste', fullChordSheet: { content: 'G D\nTe louvarei', format: 'chordpro' } };
      const message = { id: 'm-chat', type: 'song', song: { title: source.title, artist: source.artist, blocos: [], data: songShare.snapshot(source) } };
      const shared = JSON.parse(JSON.stringify(message));
      musicas = musicas.filter(song => song.title !== 'Música do Chat');
      const added = await addEventChatSongToPlaylist(shared, null);
      return { hasData: Boolean(message.song.data?.fullChordSheet?.content), sheet: added?.fullChordSheet?.content || '' };
    });
    assert.equal(chat.hasData, true, 'mensagem leva a música inteira');
    assert.match(chat.sheet, /Te louvarei/, 'quem recebe ganha a letra + cifra');
    // Link do WhatsApp (?musica=): abre a música pronta, sem tela de Guardar/editar (caso do Fábio).
    const linkPage = await (await browser.newContext({ viewport: { width: 390, height: 700 }, serviceWorkers: 'block' })).newPage();
    await linkPage.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await linkPage.route(/\/api\/shared-playlists\/link-fabio/, r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ id: 'link-fabio', playlist: { name: 'Bondade', items: [{ song: { title: 'Bondade de Deus', artist: 'Isaías Saad', key: 'G', fullChordSheet: { content: 'G       D\nTe amo, Deus', format: 'text' } } }] } }) }));
    await linkPage.goto(`http://127.0.0.1:${server.address().port}/?musica=link-fabio`);
    await linkPage.waitForFunction(() => typeof currentDetailId !== 'undefined' && musicas.some(s => s.title === 'Bondade de Deus') && String(currentDetailId).startsWith('shared_'), null, { timeout: 20000 });
    const link = await linkPage.evaluate(() => ({ sheet: Boolean(document.querySelector('#event-admin-sheet-layer.is-open, #event-admin-sheet-layer:not([hidden]) .song-share-received')), editor: /Confira a música|Editar música/.test(document.getElementById('modal-body')?.textContent || '') && document.getElementById('modal-overlay')?.style.display === 'flex', title: musicas.find(s => String(s.id) === String(currentDetailId))?.title }));
    assert.equal(link.title, 'Bondade de Deus', 'link abre a música direto');
    assert.equal(link.sheet, false, 'sem folha de Guardar');
    assert.equal(link.editor, false, 'sem tela de edição');
    console.log('pedaleira-fila-busca.test.js: OK (busca direta, 3 pontinhos, fila, pedaleira offline, chat e link de música)');
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
