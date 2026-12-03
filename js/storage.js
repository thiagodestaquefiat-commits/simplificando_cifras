// MANUTENÇÃO: Camada de armazenamento JSON no navegador; não autentica nem sincroniza dados.
// MANUTENÇÃO: As gravações retornam sucesso/falha: quem chama só deve confirmar a alteração após sucesso.
// MANUTENÇÃO: setMany tenta reverter uma gravação parcial, mas não é uma transação real de banco.
(function (global) {
  "use strict";
  let failureCount = 0;
  const listeners = new Set();
  function notifyFailure(operation, error) {
    failureCount += 1;
    const detail = { operation, code: error?.name || "StorageError" };
    listeners.forEach(listener => { try { listener(detail); } catch (_error) {} });
  }

  // ARMAZENAMENTO GRANDE (26/11): os caches da conta (eventos e biblioteca) passavam de 4 MB e o navegador
  // dá ~5 MB para o localStorage inteiro. No celular a memória enchia ("Não foi possível adicionar a música
  // ao repertório") e cada gravação regravava megabytes, travando a tela. Essas duas chaves agora ficam no
  // IndexedDB (centenas de MB), com uma cópia em memória para leitura imediata e gravação em segundo plano.
  // Se o IndexedDB não existir ou falhar, tudo continua no localStorage, exatamente como antes.
  const LARGE_KEYS = new Set(["sc_personal_event_caches_v1", "sc_personal_song_caches_v1"]);
  const DB_NAME = "roudy-storage", DB_STORE = "kv", FLUSH_DELAY_MS = 400;
  const large = { mode: "local", texts: new Map(), dirty: new Set(), versions: new Map(), timer: null, db: null, writing: null };
  // Sem IndexedDB (testes em Node, navegadores antigos): decide na hora, sem fase de espera.
  let readySettled = !global.indexedDB;
  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) { reject(new Error("IndexedDB indisponível")); return; }
      const request = global.indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(DB_STORE)) request.result.createObjectStore(DB_STORE); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("IndexedDB não abriu"));
      request.onblocked = () => reject(new Error("IndexedDB bloqueado"));
    });
  }
  function idbRequest(mode, work) {
    return new Promise((resolve, reject) => {
      let transaction;
      if (mode === "readwrite") {
        try { transaction = large.db.transaction(DB_STORE, mode, { durability: "strict" }); }
        catch (error) { if (!(error instanceof TypeError) && error?.name !== "NotSupportedError") throw error; }
      }
      transaction ||= large.db.transaction(DB_STORE, mode);
      const store = transaction.objectStore(DB_STORE);
      let result; const request = work(store); if (request) request.onsuccess = () => { result = request.result; };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error("IndexedDB falhou"));
    });
  }
  function flushLarge(keys = LARGE_KEYS) {
    if (large.mode !== "idb") return Promise.resolve(true);
    if (large.writing) {
      const { names, done } = large.writing;
      return done.then(ok => !ok && names.some(key => keys.has(key)) ? false : flushLarge(keys));
    }
    const names = [...large.dirty].filter(key => keys.has(key));
    if (!names.length) return Promise.resolve(true);
    const entries = names.map(key => [key, large.texts.get(key)]);
    names.forEach(key => large.dirty.delete(key));
    if (!large.dirty.size) { clearTimeout(large.timer); large.timer = null; }
    const done = idbRequest("readwrite", store => { entries.forEach(([key, text]) => text === undefined ? store.delete(key) : store.put(text, key)); })
      .then(() => true)
      .catch(error => { names.forEach(key => large.dirty.add(key)); console.error("Não foi possível gravar no armazenamento grande:", error); notifyFailure("save", error); return false; })
      .finally(() => { large.writing = null; });
    large.writing = { names, done };
    return done;
  }
  function scheduleLargeFlush() {
    if (large.timer) return;
    large.timer = setTimeout(() => { large.timer = null; flushLarge(); }, FLUSH_DELAY_MS);
  }
  // Pronto quando as chaves grandes já foram lidas do IndexedDB (ou ficou decidido usar o localStorage).
  const ready = (async () => {
    try {
      large.db = await openDatabase();
      const loaded = new Map();
      await idbRequest("readonly", store => { [...LARGE_KEYS].forEach(key => { const request = store.get(key); request.onsuccess = () => { if (typeof request.result === "string") loaded.set(key, request.result); }; }); });
      // Migração: o que ainda está no localStorage vai para o IndexedDB. Só depois de gravado e conferido
      // é que sai do localStorage (os dados são movidos, nunca apagados).
      const moving = [];
      [...LARGE_KEYS].forEach(key => {
        if (large.dirty.has(key)) return; // gravado nesta sessão antes de ficar pronto: vale o mais novo
        if (loaded.has(key)) { large.texts.set(key, loaded.get(key)); return; }
        const legacy = global.localStorage.getItem(key);
        if (legacy !== null) { large.texts.set(key, legacy); moving.push([key, legacy]); }
      });
      large.mode = "idb";
      if (moving.length) {
        await idbRequest("readwrite", store => { moving.forEach(([key, text]) => store.put(text, key)); });
        const check = new Map();
        await idbRequest("readonly", store => { moving.forEach(([key]) => { const request = store.get(key); request.onsuccess = () => check.set(key, request.result); }); });
        moving.forEach(([key, text]) => { if (check.get(key) === text) { try { global.localStorage.removeItem(key); } catch (_error) {} } });
      }
      if (large.dirty.size) await flushLarge();
      // Caches que já estão no IndexedDB não precisam mais da cópia antiga no localStorage.
      [...LARGE_KEYS].forEach(key => { if (loaded.has(key)) { try { global.localStorage.removeItem(key); } catch (_error) {} } });
      global.addEventListener?.("pagehide", () => { flushLarge(); });
      protectAndMeasure();
      global.document?.addEventListener?.("visibilitychange", () => { if (global.document.visibilityState === "hidden") flushLarge(); });
      return "idb";
    } catch (error) {
      if (large.db) { try { large.db.close(); } catch (_error) {} }
      large.db = null;
      // Sem IndexedDB: o que foi gravado em memória antes de decidir vai para o localStorage.
      const pending = [...large.dirty]; large.dirty.clear(); large.mode = "local";
      pending.forEach(key => { const text = large.texts.get(key); try { if (text === undefined) global.localStorage.removeItem(key); else global.localStorage.setItem(key, text); } catch (writeError) { notifyFailure("save", writeError); } });
      large.texts.clear();
      return "local";
    }
  })();
  // Proteção e medição (26/11): pede ao navegador para não apagar os dados do ROUDY quando o aparelho
  // fica sem espaço (só no app instalado, para não aparecer pergunta no navegador), e mede o espaço.
  // Se o armazenamento pequeno passar de 70%, já libera os backups antigos e registra o aviso.
  const SMALL_LIMIT_CHARS = 5 * 1024 * 1024;
  let lastUsage = null;
  function localChars() {
    let total = 0;
    try { for (let index = 0; index < global.localStorage.length; index += 1) { const key = global.localStorage.key(index); total += key.length + (global.localStorage.getItem(key) || "").length; } }
    catch (_error) {}
    return total;
  }
  async function protectAndMeasure() {
    const manager = global.navigator?.storage;
    let persisted = null;
    try {
      persisted = manager?.persisted ? await manager.persisted() : null;
      const installed = global.matchMedia?.("(display-mode: standalone)")?.matches || global.navigator?.standalone === true;
      if (persisted === false && installed && manager?.persist) persisted = await manager.persist();
    } catch (_error) {}
    let estimate = null; try { estimate = manager?.estimate ? await manager.estimate() : null; } catch (_error) {}
    const small = localChars();
    lastUsage = { smallPercent: Math.round(small / SMALL_LIMIT_CHARS * 100), smallChars: small,
      largeChars: [...large.texts.values()].reduce((sum, text) => sum + (text ? text.length : 0), 0),
      usageMB: estimate ? Math.round(estimate.usage / 1048576) : null, quotaMB: estimate ? Math.round(estimate.quota / 1048576) : null, persisted, mode: large.mode };
    if (lastUsage.smallPercent >= 70) {
      freeBackupSpace([]);
      console.warn("[ROUDY] Armazenamento pequeno acima de 70%:", lastUsage);
    }
    return lastUsage;
  }

  function largeText(key) {
    if (large.texts.has(key)) return large.texts.get(key);
    return global.localStorage.getItem(key);
  }

  function get(key, fallback) {
    try {
      const value = LARGE_KEYS.has(key) ? largeText(key) : global.localStorage.getItem(key);
      return value === null ? fallback : JSON.parse(value);
    } catch (error) {
      console.warn("Não foi possível ler os dados locais:", key, error);
      return fallback;
    }
  }

  // Memória do aparelho cheia (22/11): antes de desistir de gravar, libera espaço apagando SÓ as cópias de
  // segurança antigas (conflitos de sincronização e versões anteriores de músicas). Músicas, eventos,
  // playlists e preferências nunca são apagados. Cada rodada corta pela metade as cópias mais antigas.
  const BACKUP_PREFIXES = ["sc_sync_conflict_backups_v1", "sc_library_recovery_v1:"];
  function isQuotaError(error) {
    return Boolean(error) && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED" || error.code === 22 || error.code === 1014 || /quota/i.test(String(error.message || "")));
  }
  function freeBackupSpace(protectedKeys) {
    let freed = false;
    const keys = [];
    try { for (let index = 0; index < global.localStorage.length; index += 1) { const key = global.localStorage.key(index); if (key !== null) keys.push(key); } }
    catch (_error) { return false; }
    keys.filter(key => !protectedKeys.includes(key) && BACKUP_PREFIXES.some(prefix => key.startsWith(prefix))).forEach(key => {
      try {
        const list = JSON.parse(global.localStorage.getItem(key) || "[]");
        if (!Array.isArray(list) || list.length <= 1) { global.localStorage.removeItem(key); freed = true; return; }
        const keep = Math.floor(list.length / 2);
        // Conflitos guardam a mais nova no fim; o histórico de músicas guarda a mais nova no começo.
        const kept = key.startsWith("sc_sync_conflict_backups_v1") ? list.slice(-keep) : list.slice(0, keep);
        global.localStorage.setItem(key, JSON.stringify(kept)); freed = true;
      } catch (_error) {
        try { global.localStorage.removeItem(key); freed = true; } catch (_removeError) {}
      }
    });
    return freed;
  }
  function writeWithRoom(write, protectedKeys) {
    for (let attempt = 0; ; attempt += 1) {
      try { write(); return null; }
      catch (error) {
        if (!isQuotaError(error) || attempt >= 6 || !freeBackupSpace(protectedKeys)) return error;
      }
    }
  }

  function set(key, value) {
    // JSON.stringify(undefined) gravaria o texto "undefined" e apagaria o valor anterior.
    if (value === undefined) { console.error("Gravação ignorada: valor vazio para", key); return false; }
    const text = JSON.stringify(value);
    if (LARGE_KEYS.has(key) && large.mode === "idb") { large.texts.set(key, text); large.versions.set(key, Symbol()); large.dirty.add(key); scheduleLargeFlush(); return true; }
    if (LARGE_KEYS.has(key) && !large.db && large.mode === "local" && !readySettled) { large.texts.set(key, text); large.dirty.add(key); return true; }
    const error = writeWithRoom(() => global.localStorage.setItem(key, text), [key]);
    if (!error) return true;
    console.error("Não foi possível salvar os dados locais:", key, error);
    notifyFailure("save", error);
    return false;
  }

  // Edições explícitas não são concluídas quando entram na fila: esperam a transação.
  // Se ela falhar, não deixe o candidato rejeitado reaparecer numa gravação em segundo plano.
  async function setConfirmed(key, value) {
    const next = () => typeof value === "function" ? value(get(key, null)) : value;
    if (!LARGE_KEYS.has(key)) return set(key, next());
    if (!readySettled) await ready;
    if (large.mode !== "idb") return set(key, next());
    const keys = new Set([key]);
    // Não misture esta edição com uma transação anterior que pode abortar.
    while (large.writing) await large.writing.done;
    const hadText = large.texts.has(key), previous = large.texts.get(key), wasDirty = large.dirty.has(key);
    if (!set(key, next())) return false;
    const version = large.versions.get(key);
    if (await flushLarge(keys)) return true;
    if (large.versions.get(key) === version) {
      if (hadText) large.texts.set(key, previous); else large.texts.delete(key);
      if (wasDirty) large.dirty.add(key); else large.dirty.delete(key);
    }
    return false;
  }

  function remove(key) {
    if (LARGE_KEYS.has(key) && (large.mode === "idb" || !readySettled)) { large.texts.set(key, undefined); large.versions.set(key, Symbol()); large.dirty.add(key); if (large.mode === "idb") scheduleLargeFlush(); }
    try {
      global.localStorage.removeItem(key);
      return true;
    } catch (error) {
      console.error("Não foi possível remover os dados locais:", key, error);
      notifyFailure("remove", error);
      return false;
    }
  }

  // localStorage has no transactions. Restore the previous values if a write fails.
  function setMany(entries) {
    if (entries.some(([, value]) => value === undefined)) { console.error("Gravação ignorada: valor vazio."); return false; }
    if (entries.some(([key]) => LARGE_KEYS.has(key))) {
      const small = entries.filter(([key]) => !LARGE_KEYS.has(key));
      if (small.length && !setMany(small)) return false;
      return entries.filter(([key]) => LARGE_KEYS.has(key)).every(([key, value]) => set(key, value));
    }
    const before = new Map();
    try {
      entries.forEach(([key]) => before.set(key, global.localStorage.getItem(key)));
      const error = writeWithRoom(() => entries.forEach(([key, value]) => global.localStorage.setItem(key, JSON.stringify(value))), entries.map(([key]) => key));
      if (error) throw error;
      return true;
    } catch (error) {
      before.forEach((value, key) => {
        try { if (value === null) global.localStorage.removeItem(key); else global.localStorage.setItem(key, value); }
        catch (_rollbackError) { console.error("Não foi possível reverter uma gravação local."); }
      });
      notifyFailure("save", error);
      return false;
    }
  }

  function snapshotRaw() {
    const snapshot = {};
    try {
      for (let index = 0; index < global.localStorage.length; index += 1) {
        const key = global.localStorage.key(index);
        if (key !== null) snapshot[key] = global.localStorage.getItem(key);
      }
    } catch (error) {
      console.error("Não foi possível ler todo o armazenamento local:", error);
    }
    large.texts.forEach((text, key) => { if (text === undefined) delete snapshot[key]; else snapshot[key] = text; });
    return snapshot;
  }

  ready.then(() => { readySettled = true; }, () => { readySettled = true; });
  global.storage = Object.freeze({ get, set, setConfirmed, setMany, remove, snapshotRaw, getFailureCount: () => failureCount,
    ready, flush: () => readySettled ? flushLarge() : ready.then(() => flushLarge()), largeMode: () => large.mode, largeKeys: [...LARGE_KEYS],
    usage: () => lastUsage, measure: () => protectAndMeasure(),
    subscribeErrors(listener) { listeners.add(listener); return () => listeners.delete(listener); } });
})(window);
