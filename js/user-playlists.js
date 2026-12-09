// MANUTENÇÃO: Playlists pessoais (ex.: uma por ministro). Cada item aponta para uma música da biblioteca
// MANUTENÇÃO: e guarda o próprio tom/capo/BPM (playback). A música da biblioteca nunca é alterada por aqui.
// MANUTENÇÃO: Os dados ficam separados por conta (owner) e nunca são apagados por migração automática.
(function (global) {
  "use strict";

  const STORAGE_KEY = "sc_user_playlists_v1";
  const PLAYBACK_FIELDS = ["semitones", "capo", "bpm", "meter", "scrollSpeed", "instrument", "sheetView", "fontSize", "tablatureFontSize"];
  const listeners = new Set();

  const store = () => global.storage;
  const now = () => new Date().toISOString();
  const newId = (prefix) => prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);

  // ── Armazenamento ─────────────────────────────────────────────────────
  // As playlists ficam no IndexedDB (centenas de MB). O localStorage (~5 MB, compartilhado com a
  // biblioteca) enchia e a playlist grande não cabia. Leituras vêm da memória; gravações vão para
  // o IndexedDB. Sem IndexedDB (ou até ele abrir), usa o localStorage como antes.
  // Migração: copia o que está no localStorage para o IndexedDB e só então libera o localStorage.
  const DELETED_KEY = "sc_user_playlists_deleted_v1";
  const DB_NAME = "roudy-user-playlists-v1", DB_STORE = "kv";
  const RECORDS = { all: STORAGE_KEY, deleted: DELETED_KEY };
  const memory = {};          // { all: {...}, deleted: {...} }
  const committed = {};       // último estado gravado; não confundir com memória durante uma transação
  const dirty = new Set();    // registros alterados que ainda precisam ir para o IndexedDB
  let db = null, readyResolve, initialized = false;
  const ready = new Promise((resolve) => { readyResolve = resolve; });
  const channel = typeof global.BroadcastChannel === "function" ? new global.BroadcastChannel("roudy-user-playlists") : null;
  const plain = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const clone = (value) => JSON.parse(JSON.stringify(value));

  function localRead(name) { return plain(store() ? store().get(RECORDS[name], {}) : {}); }
  function readRecord(name) {
    if (!(name in memory)) memory[name] = localRead(name);
    return clone(memory[name]);
  }
  function idbRequest(request) {
    return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  }
  function idbPut(values) {
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(DB_STORE, "readwrite", { durability: "strict" }); }
      catch (error) { if (!(error instanceof TypeError) && error?.name !== "NotSupportedError") throw error; }
      tx ||= db.transaction(DB_STORE, "readwrite");
      Object.entries(values).forEach(([name, value]) => tx.objectStore(DB_STORE).put(value, name));
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("IndexedDB"));
    });
  }
  let flushing = null;
  function flush() {
    if (!db || !initialized || flushing) return flushing;
    const names = [...dirty];
    if (!names.length) return null;
    dirty.clear();
    const values = Object.fromEntries(names.map((name) => [name, memory[name] || {}]));
    flushing = idbPut(values).then(() => {
      Object.assign(committed, values);
      try { channel?.postMessage({ type: "changed" }); } catch (_error) {}
      return true;
    }).catch((error) => {
      console.error("[playlists] não foi possível gravar no IndexedDB:", error);
      // Não escreva uma segunda cópia que poderia trazer uma playlist excluída de volta no próximo login.
      names.forEach(name => { if (!dirty.has(name)) memory[name] = committed[name] || {}; });
      global.showToast?.("⚠️ Não foi possível salvar a playlist neste aparelho.");
      return false;
    }).then((ok) => { flushing = null; if (ok && dirty.size) flush(); return ok; });
    return flushing;
  }
  async function confirmWrites() {
    if (!initialized) await ready;
    if (!db) {
      for (const name of dirty) { if (!store()?.set(RECORDS[name], memory[name])) return false; dirty.delete(name); }
      return true;
    }
    // flush() pode começar outra transação se a playlist mudar durante a primeira.
    let pending;
    while ((pending = flush())) { if (!await pending) return false; }
    return true;
  }
  function writeRecords(values) {
    const names = Object.keys(values);
    if (db && initialized) { names.forEach(name => { memory[name] = values[name]; dirty.add(name); }); flush(); return true; }
    // IndexedDB ainda abrindo (ou indisponível): grava no localStorage como antes.
    const entries = names.map(name => [RECORDS[name], values[name]]);
    const saved = store()?.setMany ? store().setMany(entries) : entries.every(([key,value]) => store() && store().set(key,value) !== false);
    if (saved || (global.indexedDB && !initialized)) {
      names.forEach(name => { memory[name] = values[name]; if (initialized) dirty.delete(name); else dirty.add(name); });
      return true;
    }
    return false;
  }
  const writeRecord = (name, value) => writeRecords({ [name]: value });
  function notifyAll() {
    Object.keys(memory.all || {}).forEach((owner) => listeners.forEach((listener) => { try { listener(owner); } catch (_error) {} }));
    if (!Object.keys(memory.all || {}).length) listeners.forEach((listener) => { try { listener("local"); } catch (_error) {} });
  }
  // Junta duas cópias sem perder nada: por playlist, fica a atualizada por último.
  function mergeAll(primary, secondary) {
    const result = clone(plain(primary));
    for (const [owner, list] of Object.entries(plain(secondary))) {
      if (!Array.isArray(list)) continue;
      const current = Array.isArray(result[owner]) ? result[owner] : [];
      for (const playlist of list) {
        if (!playlist || !playlist.id) continue;
        const index = current.findIndex((value) => value && value.id === playlist.id);
        if (index < 0) current.push(playlist);
        else if (String(playlist.updatedAt || "") > String(current[index].updatedAt || "")) current[index] = playlist;
      }
      result[owner] = current;
    }
    return result;
  }
  async function reloadFromDb() {
    const tx = db.transaction(DB_STORE, "readonly"), objects = tx.objectStore(DB_STORE);
    const [all, deleted] = await Promise.all([idbRequest(objects.get("all")), idbRequest(objects.get("deleted"))]);
    return { all, deleted };
  }
  async function init() {
    if (!global.indexedDB) { initialized = true; readyResolve(); return; }
    try {
      db = await new Promise((resolve, reject) => {
        const request = global.indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(DB_STORE)) request.result.createObjectStore(DB_STORE); };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("IndexedDB bloqueado"));
      });
      const stored = await reloadFromDb();
      const local = { all: localRead("all"), deleted: localRead("deleted") };
      const pending = new Set(dirty);
      // Caso comum (tudo já estava no IndexedDB, nada esperando): usa o que foi lido, sem juntar, copiar e
      // regravar todas as playlists. Diagnóstico no celular (09/12/2026): essa regravação travava ~0,5 s ao abrir.
      if (!pending.size && !Object.keys(local.all).length && !Object.keys(local.deleted).length) {
        memory.all = committed.all = plain(stored.all);
        memory.deleted = committed.deleted = plain(stored.deleted);
        channel && (channel.onmessage = async () => {
          if (dirty.size || flushing) return;
          try { const fresh = await reloadFromDb(); if (dirty.size || flushing) return; memory.all = committed.all = plain(fresh.all); memory.deleted = committed.deleted = plain(fresh.deleted); notifyAll(); } catch (_error) {}
        });
        notifyAll();
        return;
      }
      // Nada se perde: IndexedDB + localStorage + o que foi gravado enquanto abria.
      memory.all = mergeAll(mergeAll(plain(stored.all), local.all), pending.has("all") ? memory.all : {});
      memory.deleted = { ...plain(stored.deleted), ...local.deleted, ...(pending.has("deleted") ? plain(memory.deleted) : {}) };
      const initial = { all: clone(memory.all), deleted: clone(memory.deleted) };
      dirty.clear();
      try { await idbPut(initial); } catch (error) { Object.keys(initial).forEach(name => dirty.add(name)); throw error; }
      Object.assign(committed, initial);
      // Já está seguro no IndexedDB: libera o espaço do localStorage.
      if (store()?.remove) Object.keys(RECORDS).filter(name => !dirty.has(name)).forEach(name => store().remove(RECORDS[name]));
      channel && (channel.onmessage = async () => {
        if (dirty.size || flushing) return;
        try { const fresh = await reloadFromDb(); if (dirty.size || flushing) return; memory.all = committed.all = plain(fresh.all); memory.deleted = committed.deleted = plain(fresh.deleted); notifyAll(); } catch (_error) {}
      });
      notifyAll();
    } catch (error) {
      console.warn("[playlists] IndexedDB indisponível; usando o armazenamento local.", error);
      db = null;
      // Grava no localStorage o que estava esperando o IndexedDB.
      dirty.forEach((name) => { if (store()?.set(RECORDS[name], memory[name])) dirty.delete(name); });
    } finally {
      initialized = true; if (dirty.size) flush(); readyResolve();
    }
  }

  function readAll() { return readRecord("all"); }

  function cleanPlayback(value) {
    const playback = {};
    if (!value || typeof value !== "object") return playback;
    for (const field of PLAYBACK_FIELDS) if (value[field] !== undefined && value[field] !== null && value[field] !== "") playback[field] = value[field];
    if (playback.semitones !== undefined) playback.semitones = Number(playback.semitones) || 0;
    if (playback.capo !== undefined) playback.capo = Math.max(0, Math.min(12, Number(playback.capo) || 0));
    return playback;
  }

  function normalizeItem(item) {
    if (!item || item.songId === undefined || item.songId === null || item.songId === "") return null;
    return { id: String(item.id || newId("pli")), songId: item.songId, playback: cleanPlayback(item.playback), notes: String(item.notes || "").slice(0, 500), ...(item.bpmResetVersion===1?{bpmResetVersion:1}:{}), ...(item.song && typeof item.song === "object" ? { song: item.song } : {}) };
  }

  function normalizePlaylist(value) {
    if (!value || typeof value !== "object") return null;
    const name = String(value.name || "").trim().slice(0, 120);
    if (!name) return null;
    return {
      id: String(value.id || newId("pl")),
      name,
      description: String(value.description || "").trim().slice(0, 300),
      visibility: value.visibility === "public" ? "public" : "private",
      coverImage: typeof value.coverImage === "string" && value.coverImage.startsWith("data:image/") ? value.coverImage : null,
      pinned: Boolean(value.pinned),
      items: (Array.isArray(value.items) ? value.items : []).map(normalizeItem).filter(Boolean),
      sharedFrom: value.sharedFrom ? String(value.sharedFrom) : null,
      ...(value.collaboration && typeof value.collaboration === "object" ? { collaboration: value.collaboration } : {}),
      // Sincronização da playlist pessoal com a nuvem (versão/assinatura do último envio); ver personal-playlist-sync.js.
      ...(value.cloud && typeof value.cloud === "object" && !value.collaboration ? { cloud: { ...value.cloud } } : {}),
      createdAt: value.createdAt || now(),
      updatedAt: value.updatedAt || now()
    };
  }

  function all(owner) {
    const values = readAll()[String(owner || "local")];
    return (Array.isArray(values) ? values : []).map(normalizePlaylist).filter(Boolean);
  }

  function list(owner) { return all(owner).filter(playlist => !playlist.collaboration?.deleted); }
  // Só leitura, sem copiar tudo (all() faz cópia profunda de todas as playlists, com músicas e capas).
  // Diagnóstico no celular (07/12/2026): a checagem de 15 em 15 s copiava tudo só para ver se havia envio
  // pendente e travava a tela ~400 ms a cada vez, inclusive com a música aberta.
  function hasPendingCollaboration(owner) {
    if (!("all" in memory)) memory.all = localRead("all");
    const values = memory.all && memory.all[String(owner || "local")];
    return Array.isArray(values) && values.some(value => value && value.collaboration && Array.isArray(value.collaboration.pending) && value.collaboration.pending.length > 0 && !value.collaboration.blocked);
  }

  // Só leitura (sem cópia): estado da colaboração de uma playlist recebida, para a checagem periódica
  // saber se algo mudou antes de copiar e regravar todas as playlists (diagnóstico no celular, 09/12/2026:
  // abrir o app travava ~2 s regravando playlists colaborativas que não tinham mudado).
  function collaborationState(owner, collaborationId) {
    if (!("all" in memory)) memory.all = localRead("all");
    const values = memory.all && memory.all[String(owner || "local")];
    const found = Array.isArray(values) && values.find(value => value && value.collaboration && value.collaboration.id === collaborationId);
    if (!found) return null;
    const collaboration = found.collaboration;
    return { version: collaboration.version, deleted: Boolean(collaboration.deleted), blocked: Boolean(collaboration.blocked),
      pending: Array.isArray(collaboration.pending) ? collaboration.pending.length : 0, members: JSON.stringify(collaboration.members ?? null) };
  }

  // Remote reception bypasses edit hooks. Each playlist and its durable queue are
  // saved together in one storage write, so a failed write never acknowledges an edit.
  function replace(owner, playlist) {
    const values = all(owner), index = values.findIndex(value => value.id === playlist.id);
    if (index < 0) values.push(playlist); else values[index] = playlist;
    return save(owner, values);
  }

  function save(owner, playlists, deleted) {
    const all = readAll();
    all[String(owner || "local")] = playlists.map(normalizePlaylist).filter(Boolean);
    const ok = deleted ? writeRecords({ all, deleted }) : writeRecord("all", all);
    if (ok) listeners.forEach((listener) => { try { listener(String(owner || "local")); } catch (_error) {} });
    return ok;
  }

  function get(owner, id) {
    return list(owner).find((playlist) => playlist.id === String(id)) || null;
  }

  function update(owner, id, change) {
    const playlists = all(owner);
    const index = playlists.findIndex((playlist) => playlist.id === String(id));
    if (index < 0) return null;
    let next = normalizePlaylist({ ...change(playlists[index]), id: playlists[index].id, createdAt: playlists[index].createdAt, updatedAt: now() });
    if (!next) return null;
    if (playlists[index].collaboration && global.playlistCollaboration) next = global.playlistCollaboration.prepare(playlists[index], next);
    playlists[index] = next;
    return save(owner, playlists) ? next : null;
  }

  function create(owner, name, items = [], extra = {}) {
    const playlist = normalizePlaylist({ ...extra, id: newId("pl"), name, items, createdAt: now(), updatedAt: now() });
    if (!playlist) return null;
    return save(owner, [...all(owner), playlist]) ? playlist : null;
  }

  function setDetails(owner, id, details) {
    return update(owner, id, playlist => ({...playlist, name:details.name, description:details.description, visibility:details.visibility}));
  }

  function rename(owner, id, name) {
    const clean = String(name || "").trim();
    if (!clean) return null;
    return update(owner, id, (playlist) => ({ ...playlist, name: clean }));
  }

  // Exclusões feitas pela pessoa, para a sincronização apagar também na nuvem.
  // A nuvem só é apagada a partir daqui: playlist que "sumiu" do aparelho por outro motivo é baixada de volta.
  function deletions(owner) {
    return { ...(readRecord("deleted")[String(owner || "local")] || {}) };
  }
  function setDeletions(owner, map) {
    const value = readRecord("deleted");
    value[String(owner || "local")] = map;
    return writeRecord("deleted", value);
  }

  function remove(owner, id, options = {}) {
    const current = get(owner, id);
    if (current?.collaboration) return Boolean(update(owner, id, playlist => ({ ...playlist, collaboration: { ...playlist.collaboration, deleted: true } })));
    const playlists = all(owner);
    const next = playlists.filter((playlist) => playlist.id !== String(id));
    if (next.length === playlists.length) return false;
    if (current?.cloud && !options.fromCloud) {
      const deleted = readRecord("deleted"), account = String(owner || "local");
      deleted[account] = { ...deleted[account], [String(id)]: { version: current.cloud.version ?? null, at: now() } };
      return save(owner, next, deleted);
    }
    return save(owner, next);
  }

  function duplicate(owner, id) {
    const source = get(owner, id);
    if (!source) return null;
    return create(owner, source.name + " (cópia)", source.items.map((item) => ({ ...item, id: undefined })), { description: source.description });
  }

  function addSong(owner, id, songId, playback = {}) {
    return update(owner, id, (playlist) => ({ ...playlist, items: [...playlist.items, { songId, playback }] }));
  }

  function removeItem(owner, id, itemId) {
    return update(owner, id, (playlist) => ({ ...playlist, items: playlist.items.filter((item) => item.id !== String(itemId)) }));
  }

  // Embedded songs are independent copies (including shared playlists).
  // Only library-backed references follow the library deletion.
  function removeLibrarySong(owner, song) {
    const ids = new Set([song?.id, song?.librarySync?.clientId].filter(value => value != null).map(String));
    let changed = false;
    const playlists = all(owner).map(playlist => {
      const items = playlist.items.filter(item => item.song || !ids.has(String(item.songId)));
      if (items.length === playlist.items.length) return playlist;
      changed = true;
      let next = normalizePlaylist({ ...playlist, items, updatedAt: now() });
      if (playlist.collaboration && global.playlistCollaboration) next = global.playlistCollaboration.prepare(playlist, next);
      return next;
    });
    return !changed || save(owner, playlists);
  }

  function moveItem(owner, id, itemId, direction) {
    return update(owner, id, (playlist) => {
      const items = [...playlist.items];
      const from = items.findIndex((item) => item.id === String(itemId));
      const to = from + Number(direction);
      if (from < 0 || to < 0 || to >= items.length) return playlist;
      const [moved] = items.splice(from, 1);
      items.splice(to, 0, moved);
      return { ...playlist, items };
    });
  }

  function setItemPlayback(owner, id, itemId, playback) {
    return update(owner, id, (playlist) => ({
      ...playlist,
      items: playlist.items.map((item) => item.id === String(itemId) ? { ...item, playback: { ...item.playback, ...cleanPlayback(playback) } } : item)
    }));
  }

  function setItemNotes(owner, id, itemId, notes) {
    return update(owner, id, (playlist) => ({ ...playlist, items: playlist.items.map((item) => item.id === String(itemId) ? { ...item, notes: String(notes || "").trim() } : item) }));
  }

  function setItemContent(owner, id, itemId, song, playback) {
    return update(owner, id, playlist => ({ ...playlist, items: playlist.items.map(item => item.id === String(itemId)
      ? { ...item, song: { ...song, id: item.song?.id ?? song.id }, ...(playback ? { playback: { ...item.playback, ...cleanPlayback(playback) } } : {}) } : item) }));
  }

  function setCoverImage(owner, id, coverImage) {
    const value = typeof coverImage === "string" && coverImage.startsWith("data:image/") ? coverImage : null;
    return update(owner, id, (playlist) => ({ ...playlist, coverImage: value }));
  }

  function setPinned(owner, id, pinned) {
    return update(owner, id, (playlist) => ({ ...playlist, pinned: Boolean(pinned) }));
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  global.userPlaylists = Object.freeze({ STORAGE_KEY, ready, flush: confirmWrites, confirmWrites, deletions, setDeletions, PLAYBACK_FIELDS, all, hasPendingCollaboration, collaborationState, replace, list, get, create, setDetails, rename, remove, duplicate, addSong, removeItem, removeLibrarySong, moveItem, setItemPlayback, setItemNotes, setItemContent, setCoverImage, setPinned, cleanPlayback, subscribe });
  init();
})(window);
