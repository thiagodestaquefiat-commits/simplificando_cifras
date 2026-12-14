const assert = require("node:assert/strict");

global.window = {
  storage: {
    snapshotRaw: () => ({
      cifras_musicas_v1: JSON.stringify([{ id: 1 }, { id: 99 }]),
      cifras_setlists_v1: JSON.stringify([{ id: 7, musicas: [99] }]),
      sc_favorites_v2: JSON.stringify(["99"]),
      chave_desconhecida: "valor-bruto-preservado",
      "sb-project-auth-token": "secret-session",
      sc_personal_song_caches_v1: JSON.stringify({ "other-account": [{ title: "Private B" }] })
    })
  }
};

global.document = {
  body: { appendChild() {} },
  createElement: () => ({ click() {}, remove() {} })
};

global.URL = {
  createObjectURL: () => "blob:teste",
  revokeObjectURL() {}
};

require("../js/library-backup-data.js");
require("../js/export-library.js");

const context = {
  ownerId: "owner-a", authenticated: true,
  catalogoPadrao: [{ id: 1 }],
  musicas: [{ id: 1 }, { id: 99 }],
  events: [{ id: 7, title: "Culto", musicas: [99], repertoire: [{ personalEdits: { "owner-a": { notes: "Minha nota" }, "owner-b": { notes: "Segredo B" } } }] }],
  playlists: [{ id: 7, musicas: [99] }],
  medleys: [{ musicId: 99 }],
  favoritos: ["99"],
  configuracoes: { tema: "escuro" }
  ,perfil:{name:'Músico',location:'São Paulo, SP',instruments:['Vocalista','Guitarrista'],email:'private@example.test',phone:'private-phone'}
};

const payload = window.libraryExporter.buildExport(context);
const result = window.libraryExporter.export(context);

assert.equal(payload.formato, "simplificando-cifras-exportacao");
assert.equal(payload.versao, 3);
assert.equal(payload.origens.sessaoAtual.perfil.location,'São Paulo, SP');
assert.deepEqual(payload.origens.sessaoAtual.perfil.instruments,['Vocalista','Guitarrista']);
assert.doesNotMatch(JSON.stringify(payload),/private@example|private-phone/);
assert.deepEqual(Object.keys(payload.origens), [
  "sessaoAtual"
]);
assert.equal(payload.origens.armazenamentoUsuario, undefined);
assert.equal(payload.escopo.ownerId, "owner-a");
assert.doesNotMatch(JSON.stringify(payload), /secret-session|Private B|Segredo B|chave_desconhecida/);
assert.equal(payload.origens.sessaoAtual.playlists, undefined);
assert.equal(payload.origens.sessaoAtual.eventos, undefined);
assert.deepEqual(payload.origens.sessaoAtual.medleys, context.medleys);
assert.deepEqual(payload.origens.sessaoAtual.favoritos, context.favoritos);
assert.deepEqual(payload.origens.sessaoAtual.configuracoes, context.configuracoes);
assert.equal(result.standardCount, 0);
assert.equal(result.storedCount, 2);

console.log("export-library.test.js: OK");
