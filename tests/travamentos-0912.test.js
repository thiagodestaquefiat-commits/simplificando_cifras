// Diagnóstico no celular do Thiago (09/12/2026): travadas de 4-8 s ao editar música e 0,4-2 s ao abrir o app.
// Cada otimização mantém exatamente o mesmo resultado de antes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(file, 'utf8');

// 1) Sincronização da biblioteca: resultado guardado pelo conteúdo — editar a música invalida na hora.
{
  const ctx = { console, structuredClone, setTimeout, clearTimeout, crypto: globalThis.crypto, navigator: { onLine: true },
    storage: { get: (_k, f) => f, set: () => true }, apiConfig: { libraryEndpoint: p => p }, addEventListener() {}, appAuth: { getAccessToken: () => null, subscribe() {} } };
  ctx.window = ctx;
  for (const file of ['js/tablature.js', 'js/song-metadata.js', 'js/song-model.js', 'js/library-sync.js']) vm.runInNewContext(read(file), ctx);
  const sync = ctx.librarySync;
  const song = { id: 's1', title: 'Teu Amor', artist: 'X', key: 'G', blocos: [{ l: 'Frase', c: 'G D' }], fullChordSheet: { content: 'G D\nTeu amor' } };
  const hash = sync.contentHash(song);
  assert.equal(sync.contentHash(structuredClone(song)), hash, 'mesmo conteúdo, mesma impressão digital');
  song.key = 'A'; // alteração no próprio objeto (sem criar outro)
  assert.notEqual(sync.contentHash(song), hash, 'mudou a música: impressão digital recalculada');
  const synced = { ...structuredClone(song), librarySync: { clientId: 'c1', serverVersion: 2, contentHash: sync.contentHash(song), baseSongData: structuredClone(song), conflict: null } };
  const remote = [{ clientId: 'c1', songData: structuredClone(song), version: 2, updatedAt: 'x', deletedAt: null }];
  assert.equal(sync.inspect([synced], remote).localPending, 0);
  synced.blocos[0].c = 'G Em'; // editou um acorde no mesmo objeto
  assert.equal(sync.inspect([synced], remote).localPending, 1, 'edição no mesmo objeto continua sendo enviada');
  const compact = sync.compactForStorage({ ...structuredClone(song), librarySync: { clientId: 'c2', serverVersion: 1, contentHash: 'h', baseSongData: structuredClone(song), conflict: null } });
  assert.equal(sync.inspect([compact], [{ ...remote[0], clientId: 'c2', version: 1 }]).localPending, 0, 'formato guardado no aparelho (impressão digital) segue sincronizado');
  compact.title = 'Outro título';
  assert.equal(sync.inspect([compact], [{ ...remote[0], clientId: 'c2', version: 1 }]).localPending, 1, 'e detecta a edição');
  assert.match(read('js/library-sync.js'), /SYNC_DEBOUNCE_MS=3000/, 'várias edições seguidas viram um envio');
}

// 2) Cópia de segurança antes de salvar: mesmo resultado, sem cópia profunda e sem busca quadrática.
{
  const ctx = { console, crypto: globalThis.crypto, Blob, storage: { data: new Map(), get(k, f) { return this.data.has(k) ? this.data.get(k) : f; }, set(k, v) { this.data.set(k, v); return true; } },
    libraryExporter: { sanitize: s => JSON.parse(JSON.stringify(s)) }, songModel: { create: s => s } };
  ctx.window = ctx;
  vm.runInNewContext(read('js/library-recovery.js'), ctx);
  const a = { id: 1, title: 'A', key: 'G', librarySync: { v: 1 }, updatedAt: '1' }, b = { id: 2, title: 'B' };
  assert.ok(ctx.libraryRecovery.beforeSave('u', [a, b], [{ ...a, librarySync: { v: 2 }, updatedAt: '2' }, b]));
  assert.equal(ctx.libraryRecovery.list('u').length, 0, 'só mudou sincronização/data: sem cópia');
  ctx.libraryRecovery.beforeSave('u', [a, b], [{ ...a, key: 'A' }]);
  assert.equal(JSON.stringify(ctx.libraryRecovery.list('u').map(e => e.reason).sort()), JSON.stringify(['antes da edição', 'antes da exclusão']));
}

// 3) Diagramas de acordes só são montados quando alguém precisa deles.
{
  const ctx = {}; ctx.window = ctx;
  vm.runInNewContext(read('js/chord-library.js'), ctx);
  assert.ok(ctx.chordLibrary.parseChord('C#m7'), 'ler acorde não precisa montar os diagramas');
  assert.equal(ctx.chordLibrary.count, 2016);
  assert.ok(ctx.chordLibrary.resolve('G/B').diagram);
}

// 4) Cópia offline só das escalas recentes; playlists colaborativas iguais não são regravadas.
{
  const offline = read('js/event-offline.js');
  assert.match(offline, /7\*86400000/);
  assert.match(offline, /!event\.date\|\|String\(event\.date\)\.slice\(0,10\)>=cutoff/);
  assert.match(read('js/playlist-collaboration.js'), /collaborationState\(owner, remote\.id\)/);
  assert.match(read('js/personal-playlist-sync.js'), /localById\.get\(id\)/);
  assert.match(read('js/card-bevel.js'), /toBlob/);
}
console.log('travamentos-0912.test.js: OK');
