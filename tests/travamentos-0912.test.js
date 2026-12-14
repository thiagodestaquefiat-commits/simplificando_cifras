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
    songModel: { create: s => s } };
  ctx.window = ctx;
  vm.runInNewContext(read('js/library-backup-data.js'), ctx);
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

// 5) Salvar várias vezes seguidas: a cópia de segurança continua guardando a versão anterior da música editada.
{
  const data = new Map();
  const ctx = { console, crypto: globalThis.crypto, Blob, structuredClone,
    storage: { get(k, f) { return data.has(k) ? JSON.parse(data.get(k)) : f; }, set(k, v) { data.set(k, JSON.stringify(v)); return true; }, remove(k) { data.delete(k); return true; } } };
  ctx.window = ctx;
  for (const file of ['js/tablature.js', 'js/song-metadata.js', 'js/song-model.js', 'js/demo-library.js', 'js/library-backup-data.js', 'js/library-recovery.js', 'js/song-repository.js']) vm.runInNewContext(read(file), ctx);
  const repo = ctx.songRepository, model = ctx.songModel;
  let songs = [model.create({ id: 'a', title: 'A', key: 'G' }), model.create({ id: 'b', title: 'B', key: 'C' })];
  assert.ok(repo.save(songs));
  songs = [model.create({ ...songs[0], key: 'A' }), songs[1]];
  assert.ok(repo.save(songs));
  songs = [songs[0], model.create({ ...songs[1], key: 'D' })];
  assert.ok(repo.save(songs));
  const history = ctx.libraryRecovery.list('guest');
  assert.equal(history.length, 2, 'uma cópia por música editada, nenhuma das que não mudaram');
  assert.equal(JSON.stringify(history.map(e => [e.song.title.replace(/ —.*/, ''), e.song.key]).sort()), JSON.stringify([['A', 'G'], ['B', 'C']]), 'guarda a versão de antes da edição');
  songs = [songs[0]];
  assert.ok(repo.save(songs));
  assert.equal(ctx.libraryRecovery.list('guest')[0].reason, 'antes da exclusão', 'excluir também guarda cópia');
  console.log('travamentos-0912.test.js: cópia de segurança em salvamentos seguidos OK');
}

// 6) Reconhecimento de "conferir mudanças": identificação cabe no limite do servidor (antes: 400 a cada abertura).
{
  const ctx = { console }; ctx.window = ctx;
  vm.runInNewContext(read('js/context-intelligence.js'), ctx);
  const src = read('js/context-intelligence.js');
  const fn = new Function('text', src.match(/function fingerprint\(parts\) \{[\s\S]*?\n  \}/)[0] + '; return fingerprint;')(v => String(v == null ? '' : v).trim());
  const short = fn(['u1', 'ev1', 'ENTER_STAGE_MODE', 3]);
  assert.equal(short, 'u1:ev1:ENTER_STAGE_MODE:3', 'curtas continuam idênticas');
  const ids = Array.from({ length: 40 }, (_, i) => `change-${i}-2026-12-09T03:15:00.000Z`).join(',');
  const long = fn(['u1', 'ev1', 'CHECK_EVENT_CHANGES', ids]);
  assert.ok(long.length <= 300, 'cabe no servidor');
  assert.equal(long, fn(['u1', 'ev1', 'CHECK_EVENT_CHANGES', ids]), 'estável');
  assert.notEqual(long, fn(['u1', 'ev1', 'CHECK_EVENT_CHANGES', ids + ',x']), 'mudança nova = identificação nova');
  console.log('travamentos-0912.test.js: reconhecimento de contexto OK');
}

// 7) Sincronização incremental: sem novidade na nuvem não baixa nenhuma música; com 1 alterada baixa só ela.
(async () => {
  const server = new Map(); const fetched = []; let fullGets = 0;
  const response = body => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) });
  const ctx = { console, structuredClone, setTimeout, clearTimeout, crypto: globalThis.crypto, navigator: { onLine: true },
    storage: { get: (_k, f) => f, set: () => true }, apiConfig: { libraryEndpoint: p => '/api/library/songs' + p }, addEventListener() {},
    appAuth: { getAccessToken: () => 'u', subscribe(fn) { ctx._auth = fn; } },
    fetch: async (url, options = {}) => {
      if (options.method === 'POST' && url.endsWith('/fetch')) { const ids = new Set(JSON.parse(options.body).clientIds); fetched.push(...ids); return response({ songs: [...server.values()].filter(r => ids.has(r.clientId)) }); }
      if (options.method === 'POST') { const results = JSON.parse(options.body).items.map(it => { const old = server.get(it.clientId); const rec = { id: 'x', clientId: it.clientId, songData: it.songData, version: (old?.version || 0) + 1, updatedAt: new Date().toISOString(), deletedAt: null }; server.set(it.clientId, rec); return { clientId: it.clientId, outcome: old ? 'updated' : 'created', song: rec }; }); return response({ results }); }
      if (url.includes('fields=versions')) return response({ versionsOnly: true, songs: [...server.values()].map(({ songData, ...rest }) => rest) });
      fullGets += 1; return response({ songs: [...server.values()] });
    } };
  ctx.window = ctx;
  for (const file of ['js/song-model.js', 'js/library-sync.js']) vm.runInNewContext(read(file), ctx);
  const sync = ctx.librarySync;
  const base = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, title: `Louvor ${i}`, artist: 'A', key: 'G', blocos: [{ l: 'Frase', c: 'G D' }] }));
  base.forEach((s, i) => server.set(`c${i}`, { id: `r${i}`, clientId: `c${i}`, songData: s, version: 2, updatedAt: '2026-12-01T00:00:00Z', deletedAt: null }));
  let songs = base.map((s, i) => ({ ...structuredClone(s), librarySync: { clientId: `c${i}`, serverVersion: 2, syncedAt: '2026-12-01T00:00:00Z', contentHash: sync.contentHash(s), baseSongData: structuredClone(s), conflict: null } }));
  sync.initialize({ getSongs: () => songs, setSongs: v => { songs = v; }, persist: v => { songs = v; return true; }, render() {}, activateOwner: () => ({ songs, migrationCandidate: false, awaitingRemoteOnboarding: false }) });
  ctx._auth({ authenticated: true, user: { id: 'u' } });
  await new Promise(r => setTimeout(r, 20));
  await sync.pull({ silent: true });
  assert.equal(fetched.length, 0, 'nada novo: nenhuma música baixada'); assert.equal(fullGets, 0);
  server.set('c3', { ...server.get('c3'), songData: { ...base[3], key: 'A' }, version: 3, updatedAt: '2026-12-09T00:00:00Z' });
  await sync.pull({ silent: true });
  assert.deepEqual([...fetched], ['c3'], 'só a alterada foi baixada');
  assert.equal(songs.find(s => s.id === 's3').key, 'A', 'alteração da nuvem chegou');
  songs = songs.map(s => s.id === 's1' ? { ...s, key: 'E' } : s);
  fetched.length = 0;
  const result = await sync.syncNow();
  assert.equal(result.attempted, 1, 'edição local enviada');
  assert.equal(server.get('c1').songData.key, 'E');
  assert.deepEqual([...new Set(fetched)], ['c1'], 'a editada é conferida com a nuvem, as outras reaproveitadas');
  assert.equal(sync.inspect(songs, [...server.values()]).pending, 0, 'tudo sincronizado');
  console.log('travamentos-0912.test.js: sincronização incremental OK');
})().catch(error => { console.error(error); process.exit(1); });

// 8) Endereços da biblioteca: a lista leve não pode ganhar barra antes do "?" (o servidor recusaria).
{
  const ctx = { location: { hostname: 'simplificandocifras.netlify.app', search: '' }, document: { querySelector: () => ({ content: 'https://api.roudy.test' }) }, sessionStorage: { getItem: () => null, setItem() {} } };
  ctx.window = ctx;
  vm.runInNewContext(read('js/ai/api-config.js'), ctx);
  const base = ctx.apiConfig.libraryEndpoint('');
  assert.equal(ctx.apiConfig.libraryEndpoint('?fields=versions'), base + '?fields=versions');
  assert.equal(ctx.apiConfig.libraryEndpoint('/fetch'), base + '/fetch');
  assert.equal(ctx.apiConfig.libraryEndpoint('/sync'), base + '/sync');
  console.log('travamentos-0912.test.js: endereços da biblioteca OK');
}

// 9) Sem internet: recusar a importação da biblioteca de visitante não apaga as músicas da conta
//    (antes: "0 músicas" offline e edições ainda não enviadas perdidas).
{
  const data = new Map();
  const ctx = { console, crypto: globalThis.crypto, Blob, structuredClone,
    storage: { get(k, f) { return data.has(k) ? JSON.parse(data.get(k)) : f; }, set(k, v) { data.set(k, JSON.stringify(v)); return true; }, remove(k) { data.delete(k); return true; } } };
  ctx.window = ctx;
  for (const file of ['js/tablature.js', 'js/song-metadata.js', 'js/song-model.js', 'js/demo-library.js', 'js/library-backup-data.js', 'js/library-recovery.js', 'js/song-repository.js']) vm.runInNewContext(read(file), ctx);
  const repo = ctx.songRepository;
  const account = [{ id: 'a1', title: 'Da conta', blocos: [], librarySync: { clientId: 'c1', serverVersion: 2, contentHash: 'h' } },
    { id: 'a2', title: 'Editada offline', blocos: [], librarySync: { clientId: 'c2', serverVersion: 1, contentHash: 'h' } }];
  data.set(repo.ownerCachesKey, JSON.stringify({ thiago: account }));
  data.set(repo.storageKey, JSON.stringify([{ id: 'g1', title: 'Visitante', blocos: [] }]));
  const guest = repo.load([]);
  const offer = repo.activateOwner('thiago', guest, []);
  assert.ok(repo.declineActiveOwnerMigration());
  assert.equal(JSON.stringify(repo.activeOwnerSongs().map(s => s.title)), JSON.stringify(['Da conta', 'Editada offline']), 'músicas da conta continuam');
  assert.equal(JSON.parse(data.get(repo.storageKey))[0].title, 'Visitante', 'biblioteca de visitante continua guardada');
  assert.ok(read('js/library-sync.js').includes('awaitingRemoteOnboarding=!accountSongs.length'), 'só espera a nuvem quando a conta não tem músicas no aparelho');
  console.log('travamentos-0912.test.js: biblioteca da conta preservada sem internet OK', offer.migrationCandidate);
}

// 10) Puxar para atualizar sem internet não recarrega a página (no celular aparecia o dinossauro do Chrome).
{
  const source = read('js/pull-refresh.js');
  const offlineGuard = source.indexOf('onLine === false'), reload = source.indexOf('global.location.reload()');
  assert.ok(offlineGuard > 0 && offlineGuard < reload, 'confere a internet antes de recarregar');
  assert.match(read('index.html'), /html,body\{width:100%;min-height:100%;overscroll-behavior-y:none\}/, 'sem o "puxar para atualizar" do navegador por cima do do app');
  console.log('travamentos-0912.test.js: puxar para atualizar sem internet OK');
}
