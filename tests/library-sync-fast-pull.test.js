// Diagnóstico no celular (07/12/2026): abrir o app com 228 músicas travava a tela 5,5 s em
// Response.json.then (library-sync.js). A sincronização ficou mais leve sem mudar o resultado.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { console, structuredClone, setTimeout, clearTimeout, crypto: globalThis.crypto, navigator: { onLine: true },
  storage: { get: (_k, f) => f, set: () => true }, apiConfig: { libraryEndpoint: p => p }, addEventListener() {},
  appAuth: { getAccessToken: () => null, subscribe() {} } };
context.window = context;
vm.runInNewContext(fs.readFileSync('js/song-model.js', 'utf8'), context);
vm.runInNewContext(fs.readFileSync('js/library-sync.js', 'utf8'), context);
const sync = context.librarySync;

// 1) A impressão digital é a mesma da versão antiga (laço for...of), inclusive com emoji e acento.
function oldHash(text) { let hash = 2166136261; for (const char of text) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619); } return (hash >>> 0).toString(16); }
const source = fs.readFileSync('js/library-sync.js', 'utf8');
const canonicalSrc = source.match(/function canonical\(value\)\{[^\n]*\}/)[0], stableSrc = source.match(/function stableStringify\(value\)\{[^\n]*\}/)[0];
const hashStart = source.indexOf('function hashValue(value){'), hashEnd = source.indexOf('return (hash>>>0).toString(16);}', hashStart) + 'return (hash>>>0).toString(16);}'.length;
const isolated = {}; vm.runInNewContext(`${canonicalSrc}\n${stableSrc}\n${source.slice(hashStart, hashEnd)}\nthis.hashValue=hashValue;this.stableStringify=stableStringify;`, isolated);
for (const value of [{ title: 'Graça 🙏 sublime', key: 'C#m' }, 'Letra com 😀😀 e \ud83d sozinho e \udc00 também', { a: [1, 'ç', '𝄞 clave'] }, '']) {
  assert.equal(isolated.hashValue(value), oldHash(isolated.stableStringify(value)), `hash idêntico para ${JSON.stringify(value)}`);
}

// 2) Mesma versão do servidor + nada mudou no aparelho: continua sincronizada, sem recalcular.
const song = { id: 's1', title: 'Teu Amor', artist: 'X', key: 'G', blocos: [{ l: 'Frase', c: 'G D' }], fullChordSheet: { content: 'G D\nTeu amor' } };
const remote = [{ clientId: 'c1', songData: structuredClone(song), version: 4, updatedAt: '2026-12-01T00:00:00Z', deletedAt: null }];
const synced = sync.merge([{ ...structuredClone(song), librarySync: { clientId: 'c1', serverVersion: 4, contentHash: sync.contentHash(song), baseSongData: structuredClone(song), conflict: null } }], remote);
assert.equal(synced.applied, 0); assert.equal(synced.conflicts.length, 0);
assert.equal(sync.inspect(synced.songs, remote).pending, 0, 'nada pendente');

// 3) Mesma versão, mas o aparelho editou: continua pendente de envio (não some a edição).
const edited = sync.merge([{ ...structuredClone(song), key: 'A', librarySync: { clientId: 'c1', serverVersion: 4, contentHash: sync.contentHash(song), baseSongData: structuredClone(song), conflict: null } }], remote);
assert.equal(edited.songs[0].key, 'A', 'edição local preservada');
assert.equal(sync.inspect(edited.songs, remote).localPending, 1, 'edição local continua aguardando envio');

// 4) Versão nova no servidor: baixa a mudança da nuvem.
const newer = [{ ...remote[0], version: 5, songData: { ...structuredClone(song), key: 'D' } }];
const downloaded = sync.merge([{ ...structuredClone(song), librarySync: { clientId: 'c1', serverVersion: 4, contentHash: sync.contentHash(song), baseSongData: structuredClone(song), conflict: null } }], newer);
assert.equal(downloaded.songs[0].key, 'D', 'mudança da nuvem chega');
assert.equal(downloaded.songs[0].librarySync.serverVersion, 5);
assert.equal(downloaded.songs[0].librarySync.contentHash, sync.contentHash(newer[0].songData), 'impressão digital da versão nova');

// 5) Diagnóstico continua com as comparações (calculadas só quando pedidas).
const diag = sync.diagnostics();
assert.ok(Array.isArray(diag.rows));
console.log('library-sync-fast-pull.test.js: OK');

// 6) Abrir o app sem nada novo na nuvem não regrava a biblioteca inteira (era 1-4 s de IndexedDB no celular).
(async () => {
  const ctx = { console, structuredClone, setTimeout, clearTimeout, crypto: globalThis.crypto, navigator: { onLine: true },
    storage: { get: (_k, f) => f, set: () => true }, apiConfig: { libraryEndpoint: p => p }, addEventListener() {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ songs: structuredClone(remote) }) }),
    appAuth: { getAccessToken: () => 'u', subscribe(fn) { ctx._auth = fn; } } };
  ctx.window = ctx;
  vm.runInNewContext(fs.readFileSync('js/song-model.js', 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync('js/library-sync.js', 'utf8'), ctx);
  let songs = [{ ...structuredClone(song), librarySync: { clientId: 'c1', serverVersion: 4, syncedAt: remote[0].updatedAt, contentHash: ctx.librarySync.contentHash(song), baseSongData: structuredClone(song), conflict: null } }];
  let writes = 0, renders = 0;
  ctx.librarySync.initialize({ getSongs: () => songs, setSongs: v => { songs = v; }, persist: () => { writes += 1; return true; }, render: () => { renders += 1; }, activateOwner: () => ({ songs, migrationCandidate: false }) });
  ctx._auth({ authenticated: true, user: { id: 'u' } });
  await new Promise(r => setTimeout(r, 30));
  const before = writes;
  await ctx.librarySync.pull({ silent: true });
  assert.equal(writes - before, 0, 'nada novo: não regrava');
  assert.equal(ctx.librarySync.getStatus().phase, 'synced');
  console.log('library-sync-fast-pull.test.js: OK (sem regravar quando nada muda)');
})().catch(error => { console.error(error); process.exitCode = 1; });
