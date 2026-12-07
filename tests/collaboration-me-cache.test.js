// Diagnóstico no celular (07/12/2026): "/me" saía 3 vezes na abertura e antes de cada ação da escala.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

let token = "token-a", subject = "user-a", meCalls = 0, now = 1_000_000;
const values = new Map();
const context = {
  console, setTimeout, clearTimeout, URL, URLSearchParams,
  Date: class extends Date { static now() { return now; } },
  navigator: { onLine: true },
  storage: { get: (k, f) => values.has(k) ? values.get(k) : f, set: (k, v) => { values.set(k, v); return true; } },
  apiConfig: { collaborationEndpoint: path => "https://api.example/api/collaboration" + path },
  appAuth: { getState: () => ({ user: { id: subject } }), getAccessToken: () => token },
  fetch: async url => {
    if (url.endsWith("/me")) { meCalls += 1; await new Promise(r => setTimeout(r, 5)); return { ok: true, status: 200, json: async () => ({ id: subject, name: "Thiago" }) }; }
    throw new Error("Rota inesperada: " + url);
  },
};
context.window = context; context.global = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync("js/event-collaboration-client.js", "utf8"), context);
const client = context.eventCollaboration;

(async () => {
  const identities = await Promise.all([client.ensureRegistered(), client.ensureRegistered(), client.ensureRegistered()]);
  assert.equal(meCalls, 1, "pedidos simultâneos dividem um único /me");
  assert.ok(identities.every(identity => identity.user.id === "user-a"));
  await client.ensureRegistered();
  assert.equal(meCalls, 1, "dentro de 5 minutos não pergunta de novo");
  now += 5 * 60 * 1000 + 1;
  await client.ensureRegistered();
  assert.equal(meCalls, 2, "depois de 5 minutos confirma de novo");
  subject = "user-b"; token = "token-b";
  const other = await client.ensureRegistered();
  assert.equal(meCalls, 3, "troca de conta nunca usa o /me da conta anterior");
  assert.equal(other.user.id, "user-b");
  console.log("collaboration-me-cache.test.js: OK");
})().catch(error => { console.error(error); process.exitCode = 1; });

// Fila pessoal: ajuste de música que não existe mais na escala sai da fila em vez de repetir 404 para sempre.
{
  const src = fs.readFileSync("js/event-collaboration-client.js", "utf8");
  const flush = src.slice(src.indexOf("async function flushPersonalQueue"), src.indexOf("return synchronized;"));
  assert.match(flush, /error\.code === "item_nao_encontrado" \|\| error\.code === "evento_nao_encontrado"/);
  assert.match(flush, /clearPersonalOperation\(operation\.eventId, operation\.itemId, ownerId\);\s*continue;/);
  console.log("collaboration-me-cache.test.js: OK (fila pessoal sem 404 eterno)");
}
