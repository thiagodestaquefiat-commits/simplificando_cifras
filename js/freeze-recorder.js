// MANUTENÇÃO: Gravador de travamentos (Thiago, 07/12/2026). Só liga com ?diagnostico=1 no link
// MANUTENÇÃO: (e desliga com ?diagnostico=0). Anota, no próprio celular, quando a tela trava e quando um
// MANUTENÇÃO: pedido ao servidor demora — em qual tela a pessoa estava. Não grava nada no banco, não
// MANUTENÇÃO: guarda token, corpo de pedido nem letra de música: só tempos, telas e endereços sem ids.
(function (global) {
  "use strict";

  const FLAG = "roudy_diagnostico";
  const LOG = "roudy_diagnostico_log";
  const FREEZE_MS = 250;      // a partir daqui a pessoa sente a tela "congelar"
  const SLOW_REQUEST_MS = 1500;
  const MAX_ENTRIES = 300;

  function storage() { try { return global.localStorage; } catch (_) { return null; } }

  function decideActive() {
    let value = null;
    try { value = new URLSearchParams(global.location?.search || "").get("diagnostico"); } catch (_) { /* sem URL */ }
    const store = storage();
    if (value === "1") { try { store?.setItem(FLAG, "1"); } catch (_) { /* sem espaço */ } return true; }
    if (value === "0") { try { store?.removeItem(FLAG); store?.removeItem(LOG); } catch (_) { /* nada */ } return false; }
    try { return store?.getItem(FLAG) === "1"; } catch (_) { return false; }
  }

  // Endereço sem dados pessoais: tira query, e troca ids/números/tokens por ":id".
  function cleanPath(url) {
    let path = String(url || "");
    try { path = new URL(path, global.location?.href || "http://localhost").pathname; } catch (_) { path = path.split("?")[0]; }
    const collections = new Set(["events", "repertoire", "messages", "users", "invitations", "direct-invitations", "personal-playlists", "shared-playlists", "shared-songs", "songs"]);
    const actions = new Set(["version", "members", "messages", "repertoire", "shared", "personal", "leader", "invitations", "direct-invitations", "respond", "me", "cover", "username", "versions", "sync", "audio", "chat"]);
    const parts = path.split("/");
    return parts.map((part, index) => {
      if (!part) return part;
      if (collections.has(parts[index - 1]) && !actions.has(part) && index > 2) return ":id";
      if (/^\d+$/.test(part) || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(part) || /^(?=.*\d)[A-Za-z0-9_-]{20,}$/.test(part) || /\d/.test(part) && part.length > 12) return ":id";
      return part.length > 40 ? part.slice(0, 40) + "…" : part;
    }).join("/");
  }

  function readGlobal(name) {
    try { return Function(`return typeof ${name} === "undefined" ? undefined : ${name}`)(); } catch (_) { return undefined; }
  }

  function visible(id) {
    const element = global.document?.getElementById(id);
    if (!element || element.hidden) return false;
    const style = global.getComputedStyle ? global.getComputedStyle(element) : null;
    return !style || (style.display !== "none" && style.visibility !== "hidden");
  }

  function screenName() {
    try {
      const detail = global.document?.getElementById("view-detail");
      if (detail && visible("view-detail")) {
        const live = detail.classList.contains("stage-mode") || detail.classList.contains("stage-clean");
        const page = readGlobal("currentSongView");
        return live ? "Ao Vivo" : `Música${page ? " (" + ({ full: "Letra e cifra", summary: "Resumo", sheet: "Partitura", tablature: "Tablaturas" }[page] || page) + ")" : ""}`;
      }
      if (visible("event-chat-view")) return "Chat da escala";
      if (visible("view-sd")) return "Escala";
      const tab = readGlobal("currentTab");
      return ({ musicas: "Home / Biblioteca", setlists: "Escalas", medley: "Medley", search: "Busca" }[tab]) || "Abertura";
    } catch (_) { return "?"; }
  }

  function createRecorder(env) {
    const now = env.now || (() => Date.now());
    const entries = [];
    const started = now();
    function add(entry) {
      entries.push({ at: now(), screen: env.screen ? env.screen() : "?", ...entry });
      if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
      env.onChange && env.onChange();
    }
    function freezes() { return entries.filter((entry) => entry.kind === "freeze"); }
    function slowRequests() { return entries.filter((entry) => entry.kind === "request" && (entry.ms >= SLOW_REQUEST_MS || entry.failed || entry.status >= 400)); }
    function clock(at) { const date = new Date(at); return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":"); }
    function seconds(ms) { return ms >= 1000 ? `${(ms / 1000).toFixed(1).replace(".", ",")} s` : `${Math.round(ms)} ms`; }
    function worst(list) { return list.reduce((max, entry) => (!max || entry.ms > max.ms ? entry : max), null); }
    function byScreen(list) {
      const totals = {};
      list.forEach((entry) => { totals[entry.screen] = (totals[entry.screen] || 0) + 1; });
      return Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([screen, count]) => `${screen} (${count})`).join(", ");
    }
    function report() {
      const info = env.info ? env.info() : {};
      const frozen = freezes(), slow = slowRequests(), wf = worst(frozen), ws = worst(slow.filter((entry) => !entry.failed));
      const lines = [
        `ROUDY — diagnóstico de travamentos · ${new Date(started).toLocaleDateString("pt-BR")} ${clock(started)} até ${clock(now())}`,
        `Aparelho: ${info.device || "?"} · ${info.cores || "?"} núcleos · ${info.memory ? info.memory + " GB" : "memória ?"} · rede ${info.network || "?"}`,
        `App: versão ${info.version || "?"} · ${info.songs ?? "?"} músicas · ${info.events ?? "?"} escalas · abriu em ${info.load ? seconds(info.load) : "?"}`,
        "",
        `Travadas de tela (≥ ${FREEZE_MS} ms): ${frozen.length}${wf ? ` · pior ${seconds(wf.ms)} em ${wf.screen}` : ""}`,
        frozen.length ? `  Onde: ${byScreen(frozen)}` : "",
        `Servidor lento (≥ ${seconds(SLOW_REQUEST_MS)}) ou com erro: ${slow.length}${ws ? ` · pior ${seconds(ws.ms)} em ${ws.method} ${ws.path}` : ""}`,
        slow.length ? `  Onde: ${byScreen(slow)}` : "",
        "",
        "Linha do tempo:",
        ...entries.filter((entry) => entry.kind === "freeze" || entry.kind === "mark" || slow.includes(entry)).map((entry) => {
          if (entry.kind === "freeze") return `${clock(entry.at)} · TRAVOU ${seconds(entry.ms)} · ${entry.screen}${entry.cause ? ` · causa: ${entry.cause}` : ""}`;
          if (entry.kind === "mark") return `${clock(entry.at)} · ${entry.text} · ${entry.screen}`;
          return `${clock(entry.at)} · SERVIDOR ${entry.failed ? "FALHOU" : seconds(entry.ms)} · ${entry.method} ${entry.path}${entry.status ? ` (${entry.status}${entry.code ? " " + entry.code : ""})` : ""}${entry.failed ? ` depois de ${seconds(entry.ms)}` : ""} · ${entry.screen}`;
        }),
      ];
      return lines.filter((line, index) => line !== "" || lines[index - 1] !== "").join("\n").trim();
    }
    return {
      entries,
      add,
      freeze(ms, cause) { if (ms >= FREEZE_MS) add({ kind: "freeze", ms: Math.round(ms), ...(cause ? { cause: String(cause).slice(0, 160) } : {}) }); },
      request(method, url, ms, status, failed, code) { add({ kind: "request", method: String(method || "GET").toUpperCase(), path: cleanPath(url), ms: Math.round(ms), status: status || 0, failed: Boolean(failed), ...(code ? { code: String(code).replace(/[^\w.-]/g, "").slice(0, 40) } : {}) }); },
      mark(text) { add({ kind: "mark", text: String(text || "").slice(0, 80) }); },
      freezes, slowRequests, report,
      restore(saved) { (Array.isArray(saved) ? saved : []).slice(-MAX_ENTRIES).forEach((entry) => entries.push(entry)); },
    };
  }

  global.roudyFreezeRecorder = { createRecorder, cleanPath, FREEZE_MS, SLOW_REQUEST_MS, active: null };
  if (!global.document || !decideActive()) return;

  // ---- Ligado: observa a tela, os pedidos e mostra um botão discreto com o relatório. ----
  let saveTimer = null, pill = null, panel = null;
  const recorder = createRecorder({
    screen: screenName,
    onChange() {
      updatePill();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { try { storage()?.setItem(LOG, JSON.stringify(recorder.entries.slice(-MAX_ENTRIES))); } catch (_) { /* sem espaço */ } }, 1000);
    },
    info() {
      const nav = global.navigator || {};
      const songs = readGlobal("musicas"), events = readGlobal("setlists");
      const ua = String(nav.userAgent || "");
      const navEntry = global.performance?.getEntriesByType?.("navigation")?.[0];
      return {
        device: (ua.match(/\(([^)]+)\)/)?.[1] || ua).split(";").slice(0, 3).join(";").slice(0, 80),
        cores: nav.hardwareConcurrency, memory: nav.deviceMemory,
        network: nav.connection?.effectiveType || (nav.onLine === false ? "offline" : "?"),
        songs: Array.isArray(songs) ? songs.length : undefined, events: Array.isArray(events) ? events.length : undefined,
        version: ["freeze-recorder", "library-sync"].map((name) => (global.document.querySelector(`script[src*="${name}.js"]`)?.getAttribute("src") || "").split("v=")[1] || "?").join("/") + " · build " + (global.document.querySelector('meta[name="roudy-build"]')?.content || "?"),
        load: navEntry ? navEntry.loadEventEnd || navEntry.domContentLoadedEventEnd : undefined,
      };
    },
  });
  try { recorder.restore(JSON.parse(storage()?.getItem(LOG) || "[]")); } catch (_) { /* log antigo ilegível */ }
  recorder.mark("Gravação iniciada (app aberto)");

  // Tela travada: o Chrome do Android informa tarefas longas; no iPhone, mede o intervalo entre quadros.
  let longTaskSupported = false;
  function scriptName(script) {
    const file = String(script.sourceURL || "").split("/").pop().split("?")[0] || "index.html";
    const fn = script.sourceFunctionName || String(script.invoker || "").replace(/^https?:\/\/[^ ]+/, "").slice(0, 60) || "?";
    return `${fn} (${file}) ${Math.round(script.duration)} ms`;
  }
  try {
    // Quadros longos (Chrome 123+): além do tempo, dizem qual função do app segurou a tela.
    new PerformanceObserver((list) => list.getEntries().forEach((entry) => {
      const scripts = [...(entry.scripts || [])].filter((script) => script.duration >= 50).sort((a, b) => b.duration - a.duration).slice(0, 2);
      recorder.freeze(entry.blockingDuration || entry.duration, scripts.map(scriptName).join(" + "));
    })).observe({ type: "long-animation-frame", buffered: true });
    longTaskSupported = true;
  } catch (_) { /* navegador sem quadros longos */ }
  if (!longTaskSupported) try {
    new PerformanceObserver((list) => list.getEntries().forEach((entry) => recorder.freeze(entry.duration))).observe({ type: "longtask", buffered: true });
    longTaskSupported = true;
  } catch (_) { /* Safari */ }
  if (!longTaskSupported && global.requestAnimationFrame) {
    let last = 0;
    const frame = (time) => {
      if (last && global.document.visibilityState === "visible" && time - last >= FREEZE_MS) recorder.freeze(time - last - 16);
      last = global.document.visibilityState === "visible" ? time : 0;
      global.requestAnimationFrame(frame);
    };
    global.requestAnimationFrame(frame);
  }

  // Pedidos ao servidor (só tempo, método, endereço sem ids e código de resposta).
  if (typeof global.fetch === "function") {
    const originalFetch = global.fetch.bind(global);
    global.fetch = function (input, init) {
      const url = typeof input === "string" ? input : input?.url;
      const method = init?.method || input?.method || "GET";
      const start = global.performance.now();
      return originalFetch(input, init).then((response) => {
        if (!/\/api\//.test(String(url || ""))) return response;
        const ms = global.performance.now() - start;
        // Erro do servidor: guarda só o código do erro (ex.: entrada_invalida), nunca a mensagem nem o corpo.
        if (response.status >= 400) response.clone().json().then((body) => recorder.request(method, url, ms, response.status, false, body?.erro?.codigo), () => recorder.request(method, url, ms, response.status, false));
        else recorder.request(method, url, ms, response.status, false);
        return response;
      }, (error) => {
        if (/\/api\//.test(String(url || "")) && error?.name !== "AbortError") recorder.request(method, url, global.performance.now() - start, 0, true);
        throw error;
      });
    };
  }
  global.document.addEventListener("visibilitychange", () => recorder.mark(global.document.visibilityState === "visible" ? "Voltou para o app" : "Saiu do app"));

  function updatePill() {
    if (!pill) return;
    const frozen = recorder.freezes().length, slow = recorder.slowRequests().length;
    pill.textContent = `● Diagnóstico · ${frozen} travada${frozen === 1 ? "" : "s"} · ${slow} lento${slow === 1 ? "" : "s"}`;
  }
  async function copyReport(button) {
    const text = recorder.report();
    let ok = false;
    try { await global.navigator.clipboard.writeText(text); ok = true; } catch (_) {
      const area = global.document.createElement("textarea");
      area.value = text; area.setAttribute("readonly", ""); area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
      global.document.body.appendChild(area); area.select();
      try { ok = global.document.execCommand("copy"); } catch (__) { ok = false; }
      area.remove();
    }
    button.textContent = ok ? "Copiado ✓ — cole no chat" : "Não copiou: segure o texto abaixo";
    if (!ok) panel.querySelector("pre").style.userSelect = "text";
  }
  function togglePanel() {
    if (panel) { panel.remove(); panel = null; return; }
    panel = global.document.createElement("section");
    panel.className = "roudy-diag-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Diagnóstico de travamentos");
    panel.innerHTML = '<header><strong>Diagnóstico de travamentos</strong><button type="button" data-diag="close" aria-label="Fechar">×</button></header>' +
      '<p>Use o ROUDY normalmente. Quando terminar, copie o relatório e cole no chat.</p>' +
      '<div class="roudy-diag-actions"><button type="button" data-diag="copy">Copiar relatório</button><button type="button" data-diag="clear">Zerar</button><button type="button" data-diag="off">Desligar</button></div><pre></pre>';
    panel.querySelector("pre").textContent = recorder.report();
    panel.addEventListener("click", (event) => {
      const action = event.target?.getAttribute?.("data-diag");
      if (action === "close") togglePanel();
      if (action === "copy") copyReport(event.target);
      if (action === "clear") { recorder.entries.splice(0); recorder.mark("Relatório zerado"); panel.querySelector("pre").textContent = recorder.report(); }
      if (action === "off") { try { storage()?.removeItem(FLAG); storage()?.removeItem(LOG); } catch (_) { /* nada */ } panel.remove(); pill.remove(); panel = null; }
    });
    global.document.body.appendChild(panel);
  }
  function mountUi() {
    const style = global.document.createElement("style");
    style.textContent = ".roudy-diag-pill{position:fixed;left:50%;top:calc(2px + var(--roudy-safe-top,env(safe-area-inset-top)));transform:translateX(-50%);z-index:2147483000;min-height:26px;padding:0 10px;white-space:nowrap;border:1px solid rgba(255,255,255,.18);border-radius:16px;background:rgba(0,0,0,.82);color:#fca5a5;font:600 11px/1 system-ui,sans-serif}" +
      ".roudy-diag-panel{position:fixed;inset:calc(34px + var(--roudy-safe-top,env(safe-area-inset-top))) 8px auto 8px;z-index:2147483001;max-height:70vh;display:flex;flex-direction:column;gap:8px;padding:12px;border:1px solid rgba(255,255,255,.16);border-radius:14px;background:#0b0f16;color:#e5e7eb;font:13px/1.35 system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.6)}" +
      ".roudy-diag-panel header{display:flex;justify-content:space-between;align-items:center}.roudy-diag-panel header button{width:36px;height:36px;border:0;background:none;color:#9ca3af;font-size:22px}" +
      ".roudy-diag-panel p{margin:0;color:#9ca3af;font-size:12px}.roudy-diag-actions{display:flex;gap:6px;flex-wrap:wrap}.roudy-diag-actions button{min-height:40px;padding:0 12px;border:1px solid rgba(255,255,255,.18);border-radius:10px;background:#111827;color:#fff;font:600 13px system-ui,sans-serif}" +
      ".roudy-diag-actions button[data-diag=copy]{background:#1d4ed8;border-color:#1d4ed8}.roudy-diag-panel pre{margin:0;overflow:auto;white-space:pre-wrap;font:11px/1.4 ui-monospace,monospace;color:#cbd5e1}";
    global.document.head.appendChild(style);
    pill = global.document.createElement("button");
    pill.type = "button"; pill.className = "roudy-diag-pill"; pill.addEventListener("click", togglePanel);
    global.document.body.appendChild(pill);
    updatePill();
  }
  if (global.document.body) mountUi(); else global.document.addEventListener("DOMContentLoaded", mountUi);
  global.roudyFreezeRecorder.active = recorder;
})(window);
