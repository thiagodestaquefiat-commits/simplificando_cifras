const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const address = "Rua das Palmeiras, 310, Centro Histórico de Blumenau, Município de Blumenau, Vale do Itajaí, Santa Catarina, Região Sul do Brasil";
const queries = [];
const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  const json = (status, body) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  if (url.pathname === "/api/auth/config") return json(200, { enabled: false });
  if (url.pathname === "/api/locations/search") {
    const query = url.searchParams.get("q");
    queries.push(query);
    if (query === "Indisponível") return json(503, {});
    if (query === "Sem resultados") return json(200, { results: [] });
    if (query === "Resposta atrasada") {
      return setTimeout(() => json(200, { results: [{ formattedAddress: "Endereço antigo" }] }), 1100);
    }
    return json(200, { results: [
      { formattedAddress: address }, { formattedAddress: address },
      { formattedAddress: "<b>Endereço alternativo</b>" }, {}, null
    ] });
  }
  const file = path.resolve(root, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(response);
});

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
    const context = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    await context.addInitScript(api => { window.SIMPLIFICANDO_CIFRAS_CONFIG = { API_BASE_URL: api }; }, base);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [], mapRequests = [];
    page.on("pageerror", error => errors.push(error.message));
    context.on("request", request => {
      if (/geoapify\.com|\/api\/locations\/(map|config)\b/i.test(request.url())) mapRequests.push(request.url());
    });

    await page.goto(base);
    await page.waitForFunction(() => loginGateAuthReady);
    const guest = page.getByRole("button", { name: "Continuar sem login" });
    if (await guest.isVisible()) await guest.click();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const dialog = page.getByRole("dialog", { name: "Criar nova escala" });
    const field = dialog.getByRole("combobox", { name: "Local" });
    const options = dialog.getByRole("listbox", { name: "Sugestões de endereços" });
    const open = async title => {
      await page.evaluate(() => openAddSetlist());
      await dialog.getByRole("textbox", { name: "Nome da escala" }).fill(title);
    };

    await open("Escala com sugestão");
    await field.fill("Blu");
    await page.waitForTimeout(500);
    assert.deepEqual(queries, [], "abrir ou digitar menos de quatro letras não consulta a API");
    await field.fill("Blum");
    await field.fill("Blumena");
    await field.fill("Blumenau");
    await options.waitFor();
    assert.deepEqual(queries, ["Blumenau"], "somente a última entrada da digitação contínua consulta");
    assert.equal(await options.getByRole("option").count(), 2);
    assert.equal(await options.locator("b").count(), 0, "texto do provedor não deve virar HTML");
    const [inputBox, listBox] = await Promise.all([field.boundingBox(), options.boundingBox()]);
    assert.ok(listBox.y >= inputBox.y + inputBox.height - 1 && listBox.x >= 0 && listBox.x + listBox.width <= 320, "lista fica abaixo do campo, dentro da largura móvel");
    await field.press("ArrowDown");
    assert.ok(await field.getAttribute("aria-activedescendant"));
    await field.press("Enter");
    assert.equal(await field.inputValue(), address);
    await options.waitFor({ state: "hidden" });

    await field.fill("Resposta atrasada");
    await page.waitForRequest(request => new URL(request.url()).searchParams.get("q") === "Resposta atrasada");
    await field.fill("Rua das Palmeiras");
    await options.getByRole("option", { name: address, exact: true }).tap();
    await page.waitForTimeout(800);
    assert.equal(await field.inputValue(), address, "resposta antiga não substitui a escolha");
    assert.equal(await options.isVisible(), false);
    assert.ok(!await page.evaluate(async () => Boolean(await caches.match("/api/locations/search?q=Blumenau"))), "consulta não é persistida pelo service worker");
    await dialog.getByRole("button", { name: "Criar escala" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.ok(address.length > 120);
    const saved = await page.evaluate(() => setlists.find(event => event.title === "Escala com sugestão"));
    assert.equal(saved.location, address);
    assert.equal(saved.eventLocation, null, "salva o texto do endereço, sem coordenadas");
    await page.locator("#view-sd").getByText(address, { exact: true }).waitFor();

    await page.evaluate(id => openEventInfoSheet(id), saved.id);
    const edit = page.getByRole("dialog", { name: "Editar escala e funções dos integrantes" });
    await edit.getByRole("textbox", { name: "Nome da escala" }).fill("Escala com endereço salvo");
    assert.equal(await edit.getByRole("textbox", { name: "Local" }).inputValue(), address);
    await edit.getByRole("button", { name: "Guardar" }).click();
    await edit.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(id => findEvent(id).location, saved.id), address, "editar outro campo não corta o endereço");

    const beforeCancel = queries.length;
    await open("Escala cancelada");
    await field.fill("Não pesquisar");
    await field.press("Escape");
    assert.equal(await field.inputValue(), "Não pesquisar");
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForTimeout(450);
    assert.equal(queries.length, beforeCancel);

    await open("Escala sem conexão");
    await field.fill("Sem resultados");
    await dialog.getByText("Nenhum endereço encontrado.", { exact: false }).waitFor();
    await field.fill("Indisponível");
    await dialog.getByText("Sugestões indisponíveis.", { exact: false }).waitFor();
    await context.setOffline(true);
    const total = queries.length;
    await field.fill("Salão da comunidade");
    await dialog.getByText("Sem conexão para buscar.", { exact: false }).waitFor();
    await dialog.getByRole("button", { name: "Criar escala" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.reload();
    await page.waitForFunction(() => setlists.some(event => event.title === "Escala sem conexão" && event.location === "Salão da comunidade"));
    assert.equal(queries.length, total, "offline não tenta buscar endereço");
    assert.deepEqual(mapRequests, []);
    assert.deepEqual(errors, []);
    console.log("event-location-autocomplete-ui.test.js: OK");
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
