// Medley no celular (26/12/2026): escolher várias partes, digitar na busca sem perder o teclado, editar no
// tom da tela com letra e acordes separados, subir/descer, reabrir o medley salvo e editar dentro da escala.
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const file = path.resolve(root, pathname === '/' ? 'index.html' : pathname.slice(1));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return response.writeHead(404).end();
  response.setHeader('Content-Type', ({'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml'})[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(response);
});
const shots = process.env.MEDLEY_SHOTS;
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })).newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept());
    const shot = async name => { if (shots) { await page.waitForTimeout(450); await page.screenshot({ path: path.join(shots, name + '.png') }); } };
    let shared = null, version = 1;
    const members = [{ id: 'lider', name: 'Líder', role: 'Liderança', isLeader: true }];
    const remote = () => ({ id: 'culto', title: 'Culto de domingo', leaderId: 'lider', creatorId: 'lider', remoteVersion: version, members, repertoire: [{ id: 'item', songId: 'antigo', order: 0, shared }] });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    await page.route('**/api/auth/config', route => route.fulfill({ json: { enabled: false, provider: 'local' } }));
    await page.route('**/api/collaboration/**', route => {
      const request = route.request(), url = request.url();
      if (url.endsWith('/capabilities')) return route.fulfill({ json: { eventSongData: 1 } });
      if (url.endsWith('/users') && request.method() === 'POST') return route.fulfill({ status: 201, json: { user: { id: 'lider', name: 'Líder' }, accessToken: 't' } });
      if (url.endsWith('/repertoire/item/shared') && request.method() === 'PATCH') { const { remoteVersion, ...changes } = request.postDataJSON(); shared = { ...shared, ...changes }; version += 1; return route.fulfill({ json: remote() }); }
      if (url.endsWith('/events/culto/version')) return route.fulfill({ json: { id: 'culto', remoteVersion: version } });
      if (url.endsWith('/events/culto')) return route.fulfill({ json: remote() });
      return route.fulfill({ status: 404, json: { erro: { codigo: 'nao_publicado', mensagem: 'teste' } } });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => typeof loginGateAuthReady !== 'undefined' && loginGateAuthReady);
    await page.evaluate(() => {
      continueWithoutLogin();
      musicas = [
        songModel.create({ id: 'altar', title: 'Altar', artist: 'T', key: 'A', blocos: [{ l: 'Bloco 1', c: 'A  E' }, { l: 'Bloco 2', c: 'A9  E  D9  E  (4x)\nDeus me chamou, Deus me chamou' }] }),
        songModel.create({ id: 'santo', title: 'Santo pra sempre', artist: 'T', key: 'G', blocos: [{ l: 'Coro', c: 'G  D  Em  C  (2x)\nGlória ao Cordeiro' }] }),
        ...musicas.filter(song => !['Altar', 'Santo pra sempre'].includes(song.title))];
      medleyBlocos = []; switchTab('medley');
    });
    // Busca: o mesmo campo continua na tela enquanto digita.
    await page.locator('.medley-add').click();
    const search = page.locator('#medley-song-search'); await search.click();
    await page.evaluate(() => { window.__field = document.getElementById('medley-song-search'); });
    await search.pressSequentially('altar');
    assert.equal(await page.evaluate(() => window.__field === document.getElementById('medley-song-search') && document.activeElement === window.__field), true, 'o campo de busca não é recriado');
    await page.locator('#medley-song-list .medley-choice', { hasText: 'Altar' }).first().click();
    // Duas partes de uma vez.
    assert.equal(await page.locator('#medley-sheet-cta').isDisabled(), true);
    await page.locator('[data-medley-part="1"]').click(); await page.locator('[data-medley-part="0"]').click();
    assert.match(await page.locator('#medley-sheet-cta').innerText(), /2 partes/);
    await shot('1-partes'); await page.locator('#medley-sheet-cta').click();
    assert.deepEqual(await page.evaluate(() => medleyBlocos.map(b => b.label)), ['Bloco 1', 'Bloco 2']);
    await page.evaluate(() => { abrirAddMedley(); selectMedleySong('santo'); selectMedleyBlock(0); confirmarAddMedley(); setMedleyGlobalKey('F#'); });
    const rows = page.locator('.medley-row');
    assert.match(await rows.nth(1).innerText(), /F#9\s+C#\s+B9\s+C#[\s\S]*Deus me chamou/, 'a letra não muda com o tom');
    assert.match(await rows.nth(2).innerText(), /Glória ao Cordeiro/);
    // Subir / descer pelo menu.
    await rows.nth(2).locator('.medley-more').click(); await shot('2-menu');
    assert.equal(await rows.nth(2).getByRole('menuitem', { name: 'Descer' }).isDisabled(), true);
    await rows.nth(2).getByRole('menuitem', { name: 'Subir' }).click();
    assert.deepEqual(await page.evaluate(() => medleyBlocos.map(b => b.musicTitle)), ['Altar', 'Santo pra sempre', 'Altar']);
    assert.equal(await page.evaluate(() => medleyGlobalKey()), 'F#');
    // Editar trecho no tom da tela, letra e acordes separados.
    await page.evaluate(() => openMedleyBlockEditor(2));
    assert.equal(await page.locator('#medley-block-chords').inputValue(), 'F#9  C#  B9  C#  (4x)');
    assert.equal(await page.locator('#medley-block-lyrics').inputValue(), 'Deus me chamou, Deus me chamou');
    await shot('3-trecho');
    await page.locator('#medley-block-lyrics').fill('Deus me chamou'); await page.locator('#medley-block-chords').fill('F#  C#  Ebm  B');
    await page.getByRole('button', { name: 'Salvar alterações' }).last().click();
    assert.match(await rows.nth(2).innerText(), /F#\s+C#\s+Ebm\s+B\s+Deus me chamou/);
    // Salvar: tom certo.
    await page.evaluate(() => { abrirSalvarMedley(); document.getElementById('medley-name').value = 'Meu medley'; confirmarSalvarMedley(); });
    const saved = await page.evaluate(() => { const s = musicas.find(m => m.title === 'Meu medley'); return { id: s.id, key: s.key, blocos: s.blocos }; });
    assert.equal(saved.key, 'F#'); assert.equal(saved.blocos.length, 3); assert.equal(saved.blocos[2].c, 'F#  C#  Ebm  B\nDeus me chamou');
    // Reabrir na biblioteca, com um rascunho no meio do caminho que não pode se perder.
    await page.evaluate(id => { medleyBlocos = [{ musicTitle: 'Rascunho', label: 'X', chords: 'C', key: 'C', capo: 0 }]; saveCurrentMedley(); openDetail(id); editMusica(id); }, saved.id);
    await page.getByRole('button', { name: 'Editar em blocos' }).first().click();
    assert.equal(await rows.count(), 3); await shot('4-reaberto');
    await page.evaluate(() => { removeMedley(1); setMedleyGlobalKey('G'); });
    await page.locator('.medley-save-copy').click();
    await page.waitForFunction(() => !medleyEditing);
    const updated = await page.evaluate(id => { const s = musicas.find(m => String(m.id) === String(id)); return { key: s.key, blocos: s.blocos, total: musicas.filter(m => m.title === 'Meu medley').length, draft: medleyBlocos.map(b => b.musicTitle), stored: medleyRepository.load(medleyActiveOwner).map(b => b.musicTitle), open: document.getElementById('view-detail').style.display, shown: document.getElementById('song-control-key').textContent }; }, saved.id);
    assert.equal(updated.key, 'G'); assert.equal(updated.shown, 'G'); assert.equal(updated.total, 1); assert.equal(updated.blocos.length, 2); assert.equal(updated.blocos[1].c, 'G  D  Em  C\nDeus me chamou');
    assert.deepEqual([updated.draft, updated.stored], [['Rascunho'], ['Rascunho']], 'o rascunho volta'); assert.notEqual(updated.open, 'none');
    // Escala: medley antigo, salvo como A com os acordes em F# (o caso da foto).
    shared = await page.evaluate(async () => {
      closeDetail(); appCurrentUser = Object.freeze({ ...appCurrentUser, id: 'lider', name: 'Líder' });
      const old = songModel.create({ id: 'antigo', title: 'Altar + Santo pra sempre', artist: 'Medley', key: 'A', blocos: [{ l: 'Altar — Bloco 2', c: 'F#9  C#  B9  C#  (4x)\nBeus me chamou' }, { l: 'Pra Sempre — Bloco 1', c: 'F#  C#  Ebm  B  (2x)' }] });
      musicas.push(old); const data = eventSongCopy(old);
      eventCollaboration.ensureLocalIdentity(appCurrentUser); await eventCollaboration.ensureRegistered(appCurrentUser);
      const event = eventModel.create({ id: 'culto', title: 'Culto de domingo', leaderId: 'lider', remoteVersion: 1, members: [{ ...appCurrentUser, isLeader: true }], repertoire: [{ id: 'item', songId: 'antigo', shared: eventEditFromSong(data) }] });
      setlists.push(event); return event.repertoire[0].shared;
    });
    await page.evaluate(() => { openSD('culto'); openEventSongEdit('culto', 'item'); }); await page.waitForTimeout(500);
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'INPUT', 'abrir não sobe o teclado');
    await shot('5-escala'); await page.locator('#event-song-edit-medley').click();
    assert.equal(await page.evaluate(() => medleyGlobalKey()), 'F#', 'mostra o tom em que os acordes estão'); await shot('6-escala-blocos');
    await page.evaluate(() => { openMedleyBlockEditor(0); document.getElementById('medley-block-lyrics').value = 'Deus me chamou'; saveMedleyBlockEdit(0); moveMedley(0, 1); });
    await page.locator('.medley-save-copy').click();
    await page.waitForFunction(() => document.getElementById('event-song-edit-layer').getAttribute('aria-hidden') === 'true' && !medleyEditing);
    assert.equal(shared.key, 'F#'); assert.equal(shared.chordSheetKey, 'F#');
    const variant = () => page.evaluate(() => { const e = findEvent('culto'), v = eventSongVariant(e, e.repertoire[0], 'lider'); return { key: v.key, blocos: v.blocos, full: v.fullChordSheet?.content || '' }; });
    let shown = await variant();
    assert.equal(shown.key, 'F#'); assert.deepEqual(shown.blocos.map(b => b.l), ['Pra Sempre — Bloco 1', 'Altar — Bloco 2']);
    assert.match(shown.blocos[1].c, /F#9\s+C#\s+B9\s+C#\s+\(4x\)\nDeus me chamou/);
    assert.equal(await page.evaluate(() => document.getElementById('view-sd').style.display), 'flex', 'volta para a escala');
    // Corrigir só o nome do tom ("Quando ele vem": C com D A E), sem mexer em nenhum acorde.
    shared = await page.evaluate(() => { const old = songModel.create({ id: 'antigo', title: 'Quando ele vem', artist: 'A', key: 'C', blocos: [{ l: 'X', c: 'D  A  E\nNosso amigo' }], fullChordSheet: { visibility: 'private', source: 'user_text', content: 'D  A  E\nNosso amigo' } }); const e = findEvent('culto'); const next = eventModel.create({ ...e, repertoire: [{ ...e.repertoire[0], shared: eventEditFromSong(eventSongCopy(old)) }] }); setlists = setlists.map(x => x.id === 'culto' ? next : x); openSD('culto'); openEventSongEdit('culto', 'item'); return next.repertoire[0].shared; });
    assert.equal(await page.locator('#event-song-edit-medley').isVisible(), false, 'o botão só aparece em medley');
    await page.locator('#event-song-edit-key').fill('A'); await page.locator('#event-song-edit-key-only').check(); await page.locator('#event-song-edit-save').click();
    await page.waitForFunction(() => document.getElementById('event-song-edit-layer').getAttribute('aria-hidden') === 'true');
    shown = await variant(); assert.equal(shown.key, 'A'); assert.match(shown.blocos[0].c, /D\s+A\s+E/); assert.match(shown.full, /D\s+A\s+E/);
    // Sem marcar a opção continua transpondo como antes.
    await page.evaluate(() => openEventSongEdit('culto', 'item')); await page.locator('#event-song-edit-key').fill('B'); await page.locator('#event-song-edit-save').click();
    await page.waitForFunction(() => document.getElementById('event-song-edit-layer').getAttribute('aria-hidden') === 'true');
    shown = await variant(); assert.equal(shown.key, 'B'); assert.match(shown.blocos[0].c, /E\s+B\s+(?:F#|Gb)/); assert.match(shown.full, /E\s+B\s+(?:F#|Gb)/);
    assert.deepEqual(errors, []);
    console.log('medley-blocks-ui.test.js: OK');
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
