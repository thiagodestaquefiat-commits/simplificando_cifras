// Gravador de travamentos (?diagnostico=1): relatório sem dados pessoais e com as telas certas.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { URLSearchParams, URL, location: { search: '', href: 'https://roudy.app/' } };
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync('js/freeze-recorder.js', 'utf8'), context);
const { createRecorder, cleanPath } = context.roudyFreezeRecorder;

assert.equal(cleanPath('https://x.up.railway.app/api/collaboration/events/8f14e45f-ceea-467a-9c3a-1b2c3d4e5f60?token=segredo'), '/api/collaboration/events/:id');
assert.equal(cleanPath('/api/library/songs/12345'), '/api/library/songs/:id');
assert.equal(cleanPath('/api/playlist-collaboration/sync'), '/api/playlist-collaboration/sync', 'nome de rota longo não vira :id');
assert.equal(cleanPath('/api/shared-songs/versions?title=Minha+Música'), '/api/shared-songs/versions');

let clock = Date.UTC(2026, 11, 7, 13, 0, 0), screen = 'Escala';
const recorder = createRecorder({ now: () => (clock += 1000), screen: () => screen, info: () => ({ device: 'Android 13; Moto G', cores: 8, memory: 4, network: '4g', songs: 170, events: 6, version: '1' }) });
recorder.freeze(120);           // abaixo do limite: não conta
recorder.freeze(820);
screen = 'Música (Letra e cifra)';
recorder.freeze(400, 'renderHome (index.html) 380 ms');
recorder.request('get', '/api/collaboration/events/abcdefghijklmnopqrstuvwxyz?x=1', 4200, 200, false);
recorder.request('post', '/api/resumo-harmonico', 300, 200, false);   // rápido: fica fora
recorder.request('get', '/api/library/songs', 9000, 0, true);
recorder.request('put', '/api/collaboration/events/12345', 400, 400, false, 'entrada_invalida <b>');
const text = recorder.report();
assert.match(text, /Travadas de tela \(≥ 250 ms\): 2 · pior 820 ms em Escala/);
assert.match(text, /Servidor lento .*: 3 · pior 4,2 s em GET \/api\/collaboration\/events\/:id/);
assert.match(text, /TRAVOU 400 ms · Música \(Letra e cifra\) · causa: renderHome \(index.html\) 380 ms/);
assert.match(text, /SERVIDOR FALHOU · GET \/api\/library\/songs .*depois de 9,0 s/);
assert.match(text, /PUT \/api\/collaboration\/events\/:id \(400 entrada_invalidab\)/, 'erro do servidor aparece com o código, sem HTML');
assert.doesNotMatch(text, /resumo-harmonico|abcdefghijklmnop|x=1/, 'pedido rápido e ids ficam fora');
assert.match(text, /170 músicas · 6 escalas/);

const html = fs.readFileSync('index.html', 'utf8');
assert.ok(html.indexOf('js/freeze-recorder.js') < html.indexOf('js/storage.js'), 'carrega antes do app para medir tudo');
console.log('freeze-recorder.test.js: OK');
