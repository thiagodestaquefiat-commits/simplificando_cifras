const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { startStaticApp } = require("./support/static-app-server");

(async () => {
  let browser, app;
  try {
    app = await startStaticApp();
    browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    await context.addInitScript(() => {
      if (!localStorage.getItem("sc_current_user_v1")) localStorage.setItem("sc_current_user_v1", JSON.stringify({ id: "fixture-leader", name: "Vinícius", role: "Liderança" }));
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const dialogs = [];
    page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
    const enter = async () => {
      await page.waitForFunction(() => loginGateAuthReady);
      const guest = page.getByRole("button", { name: "Continuar sem login" });
      if (await guest.isVisible()) await guest.click();
    };
    const menu = page.getByRole("dialog", { name: "Opções da escala" });
    const openMenu = async () => {
      await page.evaluate(() => { switchTab("setlists"); openSD("fixture-scale"); });
      await page.locator("#view-sd").getByRole("button", { name: "Mais opções da escala", exact: true }).click();
      await menu.waitFor();
    };
    const openEditor = async () => {
      await openMenu();
      await menu.getByRole("button", { name: "Editar escala", exact: true }).click();
      await page.getByRole("dialog", { name: "Editar escala e funções dos integrantes" }).waitFor();
    };
    await page.goto(app.url);
    await enter();
    assert.equal(await page.evaluate(async () => {
      const event = eventModel.create({
        id: "fixture-scale", title: "Culto de domingo", date: "2026-12-20", time: "19:00", location: "Auditório principal",
        leaderId: appCurrentUser.id,
        members: [
          { ...appCurrentUser, role: "Liderança" },
          { id: "fixture-guitar", name: "Ana", role: "Guitarra" },
          { id: "fixture-bass", name: "Lucas", role: "Baixo" }
        ],
      });
      return commitEvents([...setlists, event], { sync: false });
    }), true);
    await openMenu();
    for (const name of ["Adicionar pessoa", "Transferir liderança", "Excluir escala"]) {
      await menu.getByRole("button", { name, exact: true }).waitFor({ state: "visible" });
    }
    await menu.getByRole("button", { name: "Editar escala", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Editar escala e funções dos integrantes" });
    await dialog.waitFor();
    const fieldOrder = await dialog.locator("form").evaluate(form =>
      [...form.querySelectorAll("input, textarea, #event-info-members")].map(element => element.id));
    assert.deepEqual(fieldOrder, ["event-admin-title", "event-admin-date", "event-admin-time", "event-admin-location", "event-admin-description", "event-info-members"]);
    const leader = dialog.getByRole("combobox", { name: "Função musical de Vinícius", exact: true });
    const ana = dialog.getByRole("combobox", { name: "Função musical de Ana", exact: true });
    assert.equal(await leader.locator("option:checked").textContent(), "Sem função musical");
    assert.equal(await leader.locator('option[value="Vocal"]').textContent(), "Vocalista");
    assert.equal(await leader.locator('option[value="Guitarra"]').textContent(), "Guitarrista");
    await leader.selectOption("Vocal");
    await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
    assert.equal(await page.evaluate(() => findEvent("fixture-scale").members[0].role), "Liderança", "Cancelar não grava a seleção");

    await openEditor();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    await dialog.locator("#event-admin-title").fill("Culto de domingo à noite");
    await dialog.locator("#event-admin-time").fill("19:30");
    await leader.selectOption("Vocal");
    await ana.selectOption("Teclado");
    await page.evaluate(() => {
      const original = window.showToast;
      window.testSaveToasts = [];
      window.showToast = (message, ...args) => {
        window.testSaveToasts.push(message);
        return original(message, ...args);
      };
    });
    await dialog.getByRole("button", { name: "Guardar", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.testSaveToasts), [], "guardar a escala não dispara aviso");
    assert.deepEqual(dialogs, [], "guardar a escala não abre pop-up");
    await openEditor();
    assert.equal(await dialog.locator("#event-admin-title").inputValue(), "Culto de domingo à noite");
    assert.equal(await dialog.locator("#event-admin-time").inputValue(), "19:30");
    assert.equal(await leader.inputValue(), "Vocal");
    const response = await page.reload({ waitUntil: "domcontentloaded" });
    assert.ok(response?.fromServiceWorker());
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    await enter();
    await openEditor();
    assert.equal(await dialog.locator("#event-admin-title").inputValue(), "Culto de domingo à noite");
    assert.equal(await dialog.locator("#event-admin-time").inputValue(), "19:30");
    assert.equal(await leader.inputValue(), "Vocal");
    assert.equal(await ana.inputValue(), "Teclado");
    assert.equal(await dialog.getByRole("combobox", { name: "Função musical de Lucas", exact: true }).inputValue(), "Baixo");
    assert.deepEqual(await page.evaluate(() => {
      const event = findEvent("fixture-scale");
      return { leaderId: event.leaderId, canEdit: eventModel.canEditShared(event, appCurrentUser.id), globalRole: appCurrentUser.role };
    }), { leaderId: "fixture-leader", canEdit: true, globalRole: "Liderança" });
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), "formulário não recorta em celular");
    await page.evaluate(() => document.fonts.ready);
    if (process.env.ROUDY_MEMBER_SCREENSHOT) await page.screenshot({ path: process.env.ROUDY_MEMBER_SCREENSHOT, animations: "disabled" });

    await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
    await page.evaluate(() => {
      const event = findEvent("fixture-scale");
      event.leaderId = "fixture-guitar";
      openEventMoreActions();
    });
    await page.locator("#event-action-layer.is-open").waitFor();
    await menu.waitFor();
    assert.equal(await menu.getByRole("button", { name: "Editar escala", exact: true }).count(), 0);
    await page.evaluate(() => { closeEventActionLayer(); openEventInfoSheet("fixture-scale"); });
    assert.equal(await dialog.isVisible(), false, "integrante sem liderança não pode abrir a edição");

    // Preserve o comportamento do menu da música sem verificar nomes de classes ou números do CSS.
    await page.evaluate(() => {
      closeSD(); switchTab("musicas"); homePlaylists.openLibrary();
      const spacer = document.createElement("div");
      spacer.style.height = "1000px";
      document.querySelector("#view-main").append(spacer);
    });
    const songTrigger = page.locator("#lista-musicas").getByRole("button", { name: /^Opções de / }).first();
    const waitForSongMenu = open => page.waitForFunction(expected => {
      const menu = document.getElementById("song-options-sheet");
      if (!menu) return false;
      const style = getComputedStyle(menu);
      const rect = menu.getBoundingClientRect();
      const usable = Number(style.opacity) > 0 && style.pointerEvents !== "none" && rect.top < innerHeight && rect.bottom > 0;
      return usable === expected;
    }, open);
    await songTrigger.click();
    await waitForSongMenu(true);
    await page.mouse.move(6, 50);
    await page.mouse.down();
    await page.mouse.move(6, 80, { steps: 3 });
    await waitForSongMenu(false);
    await page.mouse.up();
    await songTrigger.click();
    await waitForSongMenu(true);
    const beforeScroll = await page.evaluate(() => {
      const before = scrollY;
      window.scrollBy({ top: 160, behavior: "instant" });
      return before;
    });
    await page.waitForFunction(before => scrollY > before, beforeScroll);
    await waitForSongMenu(false);
    assert.deepEqual(errors, []);
    console.log("event-actions-sheet: OK (menu, permissão, ordem, salvar sem aviso, reabrir e recarregar offline)");
  } finally {
    await browser?.close();
    await app?.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
