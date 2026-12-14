// Compartilhar música por link (estilo Spotify): quem envia gera uma cópia fixa;
// quem recebe abre o link e a música já abre pronta (cópia só dele), mesmo sem conta.
const assert = require("node:assert/strict");

const posts = [];
const stored = new Map();
let sharedUrl = null;
let sheetHtml = "";
let toastMessage = "";
let opened = null;
let gatePassed = false;
let token = "token-lider";

global.window = global;
global.location = { href: "https://simplificandocifras.netlify.app/" };
global.history = { state: null, replaceState(_s, _t, url) { global.location.href = url; } };
Object.defineProperty(global, "navigator", { configurable: true, value: { onLine: true, share: async ({ url }) => { sharedUrl = url; }, clipboard: { writeText: async () => {} } } });
global.apiConfig = { API_BASE_URL: "https://api.example" };
global.appAuth = { getAccessToken: () => token };
global.showToast = (message) => { toastMessage = message; };
global.eventSongCopy = (song, state) => ({ ...song, key: state.semitones ? "A" : song.key, capo: state.capo ?? song.capo, playbackSettings: { semitones: 0 } });
global.songFormat = { fromLegacy: (song) => ({ fullChordSheet: { content: song.cifra } }), simpleText: () => "" };
global.eventAdminHeader = (title, action) => `<header>${title}|${action}</header>`;
global.showEventAdminSheet = (html) => { sheetHtml = html; };
global.closeEventAdminSheet = () => {};
global.eventAdminSheetState = null;
global.songModel = {
  create: (value) => ({ ...value }),
  findDuplicate: (list, candidate) => list.find((song) => song.title === candidate.title && song.artist === candidate.artist) || null
};
global.musicas = [];
global.commitSongs = (next) => { global.musicas = next; return true; };
global.renderMusicas = () => {};
global.openDetail = (id) => { opened = id; };
global.continueWithoutLogin = () => { gatePassed = true; };
global.fetch = async (url, options = {}) => {
  if (options.method === "POST") {
    const body = JSON.parse(options.body);
    posts.push({ url, body, auth: options.headers.Authorization });
    stored.set("abc-123", body);
    return { ok: true, status: 201, async json() { return { id: "abc-123" }; } };
  }
  const id = url.split("/").pop();
  const data = stored.get(id);
  return data
    ? { ok: true, status: 200, async json() { return { id, playlist: data }; } }
    : { ok: false, status: 404, async json() { return { erro: { mensagem: "Playlist não encontrada." } }; } };
};

require("../js/song-share.js");

(async () => {
  // 1) Quem envia: link com cópia fixa no tom atual, sem dados de sincronização da biblioteca.
  const original = { id: "song-1", title: "Isaías 9", artist: "Fernandinho", key: "D", capo: 2, cifra: "C G Am F", librarySync: { clientId: "x" } };
  await window.songShare.share(original, { semitones: 7 });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "https://api.example/api/shared-playlists");
  assert.equal(posts[0].auth, "Bearer token-lider");
  const sent = posts[0].body.items[0].song;
  assert.equal(sent.key, "A", "envia no tom de quem compartilhou");
  assert.equal(sent.librarySync, undefined, "não envia metadados da biblioteca");
  assert.equal(sent.id, undefined, "não envia o id da biblioteca de quem enviou");
  assert.equal(sharedUrl, "https://simplificandocifras.netlify.app/?musica=abc-123");

  // Quem envia altera a música depois: o link continua com a cópia antiga.
  original.cifra = "MUDOU";
  assert.equal(stored.get("abc-123").items[0].song.cifra, "C G Am F");

  // 2) Quem recebe pelo WhatsApp, sem conta: a música já abre pronta, sem tela para conferir/guardar.
  token = null;
  let releaseAuth;
  global.roudyAuthReady = new Promise((resolve) => { releaseAuth = resolve; });
  global.location.href = sharedUrl;
  window.songShare.checkLink();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(gatePassed, "abre mesmo sem conta");
  assert.ok(!global.location.href.includes("musica="), "remove o parâmetro do endereço");
  assert.equal(global.musicas.length, 0, "espera a conta carregar antes de salvar");
  releaseAuth({});
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(sheetHtml, "", "não mostra tela de Guardar");
  assert.equal(global.musicas.length, 1);
  const saved = global.musicas[0];
  assert.match(saved.id, /^shared_/, "a cópia ganha id próprio de quem recebeu");
  assert.equal(saved.key, "A");
  assert.equal(saved.cifra, "C G Am F", "vem com a cifra");
  assert.equal(opened, saved.id, "abre a música direto");

  // 3) Abrir o link de novo: não duplica, só abre a que já tem.
  opened = null;
  global.location.href = sharedUrl;
  window.songShare.checkLink();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(global.musicas.length, 1, "não duplica");
  assert.equal(opened, saved.id);
  assert.match(toastMessage, /já tem/);

  // Se não der para salvar, cai no plano B: folha com a música e o botão Guardar.
  global.musicas = [];
  const commit = global.commitSongs;
  global.commitSongs = () => false;
  global.location.href = sharedUrl;
  window.songShare.checkLink();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.match(sheetHtml, /Isaías 9/);
  assert.match(sheetHtml, /C G Am F/);
  global.commitSongs = commit;

  // 4) Sem conta, quem tenta enviar recebe o compartilhamento só em texto.
  sharedUrl = "não usado";
  await window.songShare.share(original);
  assert.equal(posts.length, 1, "sem conta não cria link");

  // Sem rede, a busca pelo link pode falhar antes de a sessão local terminar de carregar.
  const fetch = global.fetch;
  global.roudyAuthReady = new Promise(() => {});
  global.fetch = async () => { throw new Error("Sem conexão"); };
  let savedOffline = false;
  global.commitSongs = () => { savedOffline = true; return true; };
  try {
    await window.songShare.openDirect("link-offline");
    assert.match(toastMessage, /Sem conexão/);
    assert.equal(savedOffline, false, "um link sem resposta não grava nada na biblioteca");
  } finally {
    global.fetch = fetch;
    global.commitSongs = commit;
  }

  console.log("song-share.test.js: OK");
})().catch((error) => { console.error(error); process.exit(1); });
