// MANUTENÇÃO: Repositório local de músicas: normalização, migração legada e caches separados por proprietário.
// MANUTENÇÃO: Não misture a biblioteca do visitante com a de uma conta apenas porque houve login.
// MANUTENÇÃO: A remoção de cópias legadas depende de verificações de segurança para não perder músicas.
(function (global) {
  "use strict";

  const CURRENT_STORAGE_KEY = "sc_songs_v1";
  const LEGACY_STORAGE_KEY = "cifras_musicas_v1";
  const OWNER_CACHES_KEY = "sc_personal_song_caches_v1";
  const OWNER_DELETIONS_KEY = "sc_personal_song_deletions_v1";
  const LEGACY_OWNER_KEY = "sc_legacy_library_owner_v1";
  const SEED_ONLY_KEY = "sc_seed_library_only_v1";
  let activeOwnerId = null;
  // Última lista gravada por este aparelho (mesmos objetos da memória). Na cópia de segurança antes de salvar,
  // as músicas que não mudaram são reconhecidas na hora, sem reler e comparar a biblioteca inteira.
  // Diagnóstico no celular (09/12/2026): cada salvamento relia e comparava as 228 músicas (~2 s).
  let lastSaved = null;
  const saveScope = () => activeOwnerId && activeOwnerId !== legacyCandidateOwnerId ? "owner:" + activeOwnerId : activeOwnerId ? "legacy:" + activeOwnerId : "current";
  let legacyCandidateOwnerId = null;
  let storedLibraryExistedAtBoot = false;

  function requireDependencies() {
    if (!global.storage || !global.songModel) {
      throw new Error("storage e songModel devem ser carregados antes de songRepository.");
    }
  }

  // Cada música completa guardava a Letra + Cifras duas vezes (em song.fullChordSheet e de novo em
  // song.editorData.fullChordSheet). Com a força-tarefa completando as cifras, a biblioteca passou
  // do limite do navegador (~5 MB) e o salvar falhava. A cópia de dentro do editorData só é lida
  // quando falta a de fora (songFormat.fromLegacy), então ela não vai mais para o armazenamento.
  // Também troca a cópia inteira da música guardada pela sincronização (librarySync.baseSongData)
  // pela impressão digital dela (librarySync.compactForStorage).
  function forStorage(songs) {
    const compactSync = global.librarySync && typeof global.librarySync.compactForStorage === "function"
      ? global.librarySync.compactForStorage : (song) => song;
    return (Array.isArray(songs) ? songs : []).map(compactSync).map((song) => {
      const editor = song && song.editorData;
      if (!editor || typeof editor !== "object") return song;
      const keepSheet = !song.fullChordSheet && editor.fullChordSheet;
      const keepTab = !song.tablature && editor.tablature;
      if (keepSheet && keepTab) return song;
      if (!("fullChordSheet" in editor) && !("tablature" in editor)) return song;
      const compact = { ...editor };
      if (!keepSheet) delete compact.fullChordSheet;
      if (!keepTab) delete compact.tablature;
      return { ...song, editorData: compact };
    });
  }

  function persistCurrent(songs) {
    const saved = global.storage.set(CURRENT_STORAGE_KEY, forStorage(songs));
    if (saved) releaseLegacyCopy();
    return saved;
  }

  // A gaveta antiga (cifras_musicas_v1, do tempo do Simplificando Cifras) recebia uma cópia
  // idêntica da biblioteca a cada save, dobrando o espaço usado. Agora ela só é lida como
  // reserva e é esvaziada SOMENTE quando a gaveta atual já tem todas as músicas dela.
  function releaseLegacyCopy() {
    const legacy = global.storage.get(LEGACY_STORAGE_KEY, null);
    if (!Array.isArray(legacy)) return true;
    const current = global.storage.get(CURRENT_STORAGE_KEY, null);
    if (!Array.isArray(current)) return false;
    const currentIds = new Set(current.map((song) => String(song && song.id)));
    const safe = JSON.stringify(legacy) === JSON.stringify(current) ||
      legacy.every((song) => currentIds.has(String(song && song.id)));
    if (!safe || typeof global.storage.remove !== "function") return false;
    return global.storage.remove(LEGACY_STORAGE_KEY);
  }

  // Sair da conta: apaga do aparelho as músicas DESTA conta (a cópia oficial está na nuvem).
  // Quem chama é responsável por confirmar antes que não há alterações pendentes de envio.
  function purgeOwner(ownerId) {
    const owner = String(ownerId || "").trim();
    if (!owner) return false;
    if (activeOwnerId === owner) return false; // nunca apaga a conta ainda ativa
    const caches = ownerCaches();
    if (Object.prototype.hasOwnProperty.call(caches, owner)) {
      delete caches[owner];
      if (!global.storage.set(OWNER_CACHES_KEY, caches)) return false;
    }
    const deletions = global.storage.get(OWNER_DELETIONS_KEY, {});
    if (deletions && typeof deletions === "object" && Object.prototype.hasOwnProperty.call(deletions, owner)) {
      delete deletions[owner];
      global.storage.set(OWNER_DELETIONS_KEY, deletions);
    }
    if (String(global.storage.get(LEGACY_OWNER_KEY, "") || "") === owner) global.storage.set(LEGACY_OWNER_KEY, "");
    if (typeof global.storage.remove === "function") global.storage.remove("sc_library_recovery_v1:" + owner);
    return true;
  }

  function normalized(collection) {
    return global.songModel.normalizeCollection(Array.isArray(collection) ? collection : []);
  }

  function migrateCollection(collection) {
    const migration = global.demoLibrary ? global.demoLibrary.migrate(collection) : { songs: collection, removed: 0, seeded: false };
    const songs = normalized(migration.songs);
    if (migration.removed && global.demoLibrary) global.demoLibrary.markMigrated(global.storage, { removed: migration.removed, seeded: migration.seeded });
    return { ...migration, songs };
  }

  function hasStoredLibrary() {
    return Array.isArray(global.storage.get(CURRENT_STORAGE_KEY, null)) || Array.isArray(global.storage.get(LEGACY_STORAGE_KEY, null));
  }

  function ownerCaches() {
    const value = global.storage.get(OWNER_CACHES_KEY, {});
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function ownerDeletions() {
    const value = global.storage.get(OWNER_DELETIONS_KEY, {});
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function deletedClientIds(ownerId) {
    const values = ownerDeletions()[String(ownerId)] || {};
    return new Set(Object.keys(values));
  }

  function filterDeleted(ownerId, collection) {
    const deleted = deletedClientIds(ownerId);
    return migrateCollection(collection).songs.filter((song) => {
      const clientId = String(song && song.librarySync && song.librarySync.clientId || "").trim();
      return !clientId || !deleted.has(clientId);
    });
  }

  function saveOwnerCache(ownerId, collection, confirmed = false) {
    const compact = forStorage(filterDeleted(ownerId, collection));
    if (confirmed && global.storage.setConfirmed) {
      return global.storage.setConfirmed(OWNER_CACHES_KEY, latest => ({ ...(latest || {}), [String(ownerId)]: compact }));
    }
    const caches = ownerCaches();
    // Compacta todas as contas guardadas, não só a ativa: o espaço é um só para o site todo.
    Object.keys(caches).forEach((key) => { if (Array.isArray(caches[key])) caches[key] = forStorage(caches[key]); });
    caches[String(ownerId)] = compact;
    return global.storage.set(OWNER_CACHES_KEY, caches);
  }

  function deletionClientId(songOrClientId) {
    return String(typeof songOrClientId === "string" ? songOrClientId : songOrClientId && songOrClientId.librarySync && songOrClientId.librarySync.clientId || "").trim();
  }

  // Registra várias exclusões com UMA leitura e UMA gravação do armazenamento.
  // Exclusões que já estão registradas sem nenhuma mudança não gravam nada:
  // a sincronização recebe todas as exclusões da nuvem a cada abertura e,
  // antes, cada uma relia e regravava a biblioteca inteira (lento no celular).
  function markDeletedMany(values, confirmed) {
    if (!activeOwnerId) return false;
    const list = Array.isArray(values) ? values : [];
    const deletions = ownerDeletions();
    const ownerValues = deletions[activeOwnerId] && typeof deletions[activeOwnerId] === "object" ? deletions[activeOwnerId] : {};
    let valid = true;
    let changed = false;
    for (const songOrClientId of list) {
      const clientId = deletionClientId(songOrClientId);
      if (!clientId) { valid = false; continue; }
      const existing = ownerValues[clientId];
      const isObject = Boolean(existing && typeof existing === "object");
      const entry = isObject ? { ...existing } : { deletedAt: typeof existing === "string" ? existing : new Date().toISOString(), confirmedAt: null };
      let entryChanged = !isObject;
      if (typeof songOrClientId === "object" && songOrClientId?.librarySync?.serverVersion != null && entry.serverVersion == null) { entry.serverVersion = songOrClientId.librarySync.serverVersion; entryChanged = true; }
      if (confirmed && !entry.confirmedAt) { entry.confirmedAt = new Date().toISOString(); entryChanged = true; }
      if (entryChanged) { ownerValues[clientId] = entry; changed = true; }
    }
    if (!changed) return valid;
    deletions[activeOwnerId] = ownerValues;
    const saved = global.storage.set(OWNER_DELETIONS_KEY, deletions);
    if (saved) {
      const caches = ownerCaches();
      if (Array.isArray(caches[activeOwnerId])) saveOwnerCache(activeOwnerId, caches[activeOwnerId]);
    }
    return saved && valid;
  }

  function markDeleted(songOrClientId, confirmed) {
    if (!activeOwnerId) return false;
    if (!deletionClientId(songOrClientId)) return false;
    return markDeletedMany([songOrClientId], confirmed);
  }

  function confirmDeleted(clientId) {
    return markDeleted(String(clientId || ""), true);
  }

  function stableSongIdentity(song) {
    const clientId = String(song && song.librarySync && song.librarySync.clientId || "").trim();
    if (clientId) return `client:${clientId}`;
    const id = song && song.id;
    return id === undefined || id === null || String(id).trim() === "" ? null : `id:${String(id)}`;
  }

  // A entrada já saiu de filterDeleted, que normaliza antes de aplicar as exclusões.
  function mergeLegacyWithOwnerCache(legacySongs, cachedSongs) {
    const cachedByIdentity = new Map();
    cachedSongs.forEach((song) => {
      const identity = stableSongIdentity(song);
      if (identity) cachedByIdentity.set(identity, song);
    });

    const merged = legacySongs.map((song) => {
      const identity = stableSongIdentity(song);
      return identity && cachedByIdentity.has(identity) ? cachedByIdentity.get(identity) : song;
    });
    const mergedIdentities = new Set(merged.map(stableSongIdentity).filter(Boolean));
    cachedSongs.forEach((song) => {
      const identity = stableSongIdentity(song);
      if (identity && mergedIdentities.has(identity)) return;
      merged.push(song);
      if (identity) mergedIdentities.add(identity);
    });
    return merged;
  }

  function hasSongsMissingFromCache(legacySongs, cachedSongs) {
    const cachedIdentities = new Set(cachedSongs.map(stableSongIdentity).filter(Boolean));
    return legacySongs.some((song) => {
      const identity = stableSongIdentity(song);
      return !identity || !cachedIdentities.has(identity);
    });
  }

  function activateOwner(ownerId, currentSongs, defaultSongs) {
    requireDependencies();
    const nextOwner = String(ownerId || "").trim();
    if (!nextOwner) return { songs: normalized(currentSongs), migrationCandidate: false, ownerId: null };
    if (activeOwnerId && activeOwnerId !== nextOwner && activeOwnerId !== legacyCandidateOwnerId) {
      saveOwnerCache(activeOwnerId, currentSongs);
    }
    if (activeOwnerId !== nextOwner) global.tablature?.clearPresentationCache?.();
    activeOwnerId = nextOwner;
    lastSaved = null;
    const caches = ownerCaches();
    const reservedOwner = String(global.storage.get(LEGACY_OWNER_KEY, "") || "").trim();
    const seedOnly = Boolean(global.storage.get(SEED_ONLY_KEY, false));
    const canCheckLegacy = (!reservedOwner || reservedOwner === nextOwner) && storedLibraryExistedAtBoot;
    const stored = seedOnly || canCheckLegacy ? global.storage.get(CURRENT_STORAGE_KEY, null) : null;
    const legacy = (seedOnly || canCheckLegacy) && !Array.isArray(stored) ? global.storage.get(LEGACY_STORAGE_KEY, null) : null;
    const candidate = Array.isArray(stored) || Array.isArray(legacy) ? filterDeleted(nextOwner, Array.isArray(stored) ? stored : legacy) : [];
    const seedOnlyCandidate = seedOnly && candidate.length > 0 &&
      global.demoLibrary && candidate.every((song) => global.demoLibrary.isDemoSong(song));
    const canUseLegacyCandidate = canCheckLegacy && candidate.length > 0;
    if (seedOnlyCandidate && (!Array.isArray(caches[nextOwner]) || caches[nextOwner].every((song) => global.demoLibrary.isDemoSong(song)))) {
      legacyCandidateOwnerId = null;
      return { songs: [], migrationCandidate: false, ownerId: nextOwner, awaitingRemoteOnboarding: true };
    }
    if (Array.isArray(caches[nextOwner])) {
      caches[nextOwner] = filterDeleted(nextOwner, caches[nextOwner]);
      if (canUseLegacyCandidate) {
        if (!reservedOwner) global.storage.set(LEGACY_OWNER_KEY, nextOwner);
        const migrationCandidate = hasSongsMissingFromCache(candidate, caches[nextOwner]);
        legacyCandidateOwnerId = migrationCandidate ? nextOwner : null;
        return {
          songs: mergeLegacyWithOwnerCache(candidate, caches[nextOwner]),
          migrationCandidate,
          ownerId: nextOwner,
          awaitingRemoteOnboarding: !migrationCandidate
        };
      }
      legacyCandidateOwnerId = null;
      return {
        songs: caches[nextOwner],
        migrationCandidate: false,
        ownerId: nextOwner,
        awaitingRemoteOnboarding: true
      };
    }
    if (canUseLegacyCandidate) {
      if (!reservedOwner) global.storage.set(LEGACY_OWNER_KEY, nextOwner);
      legacyCandidateOwnerId = nextOwner;
      return { songs: candidate, migrationCandidate: true, ownerId: nextOwner };
    }
    legacyCandidateOwnerId = null;
    return { songs: [], migrationCandidate: false, ownerId: nextOwner, awaitingRemoteOnboarding: true };
  }

  // Encerra a sessão de dono ativo (logout). O cache privado da conta em
  // sc_personal_song_caches_v1 NÃO é apagado — só deixa de ser o alvo de
  // save(). A partir daqui save() volta a gravar no armazenamento local
  // anônimo. Deliberadamente NÃO reusa load(): load() atualiza
  // storedLibraryExistedAtBoot, e essa flag precisa continuar refletindo o
  // que existia no boot real da página, não o que passou a existir no
  // armazenamento anônimo no meio da sessão — senão uma edição feita
  // "deslogado" passaria a se qualificar como candidata de migração
  // silenciosa (activateOwner) para a conta que logar a seguir, mesmo que
  // seja a mesma conta que acabou de sair.
  function deactivateOwner(currentSongs, anonymousSongs) {
    if (activeOwnerId && Array.isArray(currentSongs) && activeOwnerId !== legacyCandidateOwnerId) {
      saveOwnerCache(activeOwnerId, currentSongs);
    }
    if (activeOwnerId) global.tablature?.clearPresentationCache?.();
    activeOwnerId = null;
    legacyCandidateOwnerId = null;
    lastSaved = null;
    if (arguments.length > 1) {
      const anonymous = migrateCollection(Array.isArray(anonymousSongs) ? anonymousSongs : []).songs;
      global.storage.set(SEED_ONLY_KEY, false);
      persistCurrent(anonymous);
      return anonymous;
    }
    const defaultSongs = currentSongs;
    const stored = global.storage.get(CURRENT_STORAGE_KEY, null);
    if (Array.isArray(stored)) return migrateCollection(stored).songs;
    const legacy = global.storage.get(LEGACY_STORAGE_KEY, null);
    return migrateCollection(Array.isArray(legacy) ? legacy : defaultSongs).songs;
  }

  function confirmActiveOwner(collection) {
    if (!activeOwnerId) return false;
    const saved = saveOwnerCache(activeOwnerId, collection);
    if (saved) {
      global.storage.set(LEGACY_OWNER_KEY, activeOwnerId);
      legacyCandidateOwnerId = null;
    }
    return saved;
  }

  function declineActiveOwnerMigration() {
    if (!activeOwnerId) return false;
    const reservedOwner = String(global.storage.get(LEGACY_OWNER_KEY, "") || "").trim();
    if (reservedOwner === activeOwnerId) global.storage.set(LEGACY_OWNER_KEY, "");
    // Recusar a importação da biblioteca de visitante NÃO apaga as músicas da conta que já estavam neste
    // aparelho (as que vieram da nuvem ou esperam envio): só tira o que não é da conta. Antes o cache da
    // conta era zerado; sem internet o app abria com "0 músicas" e edições ainda não enviadas se perdiam.
    const caches = ownerCaches();
    const current = Array.isArray(caches[activeOwnerId]) ? caches[activeOwnerId] : null;
    const accountSongs = (current || []).filter((song) => song && song.librarySync && String(song.librarySync.clientId || "").trim());
    // Nada a tirar: não regrava a biblioteca inteira à toa (≈1,5 s no celular).
    if (current && accountSongs.length === current.length) { legacyCandidateOwnerId = null; return true; }
    caches[activeOwnerId] = accountSongs;
    const saved = global.storage.set(OWNER_CACHES_KEY, caches);
    legacyCandidateOwnerId = null;
    return saved;
  }

  function activeOwnerSongs() {
    if (!activeOwnerId) return [];
    const cached = ownerCaches()[activeOwnerId];
    return Array.isArray(cached) ? normalized(filterDeleted(activeOwnerId, cached)) : [];
  }

  function load(defaultSongs) {
    requireDependencies();
    const current = global.storage.get(CURRENT_STORAGE_KEY, null);
    if (Array.isArray(current)) {
      storedLibraryExistedAtBoot = current.length > 0;
      const migration = migrateCollection(current);
      const metadataChanged=global.songMetadata&&current.some(song=>JSON.stringify(global.songMetadata.repair(song))!==JSON.stringify(song));
      if (migration.removed || metadataChanged) persistCurrent(migration.songs);
      return migration.songs;
    }

    const legacy = global.storage.get(LEGACY_STORAGE_KEY, null);
    const source = Array.isArray(legacy) ? legacy : defaultSongs;
    const songs = migrateCollection(source).songs;
    storedLibraryExistedAtBoot = songs.length > 0;
    if (!Array.isArray(legacy)) global.storage.set(SEED_ONLY_KEY, true);
    persistCurrent(songs);
    return songs;
  }

  function save(collection, { confirmed = false } = {}) {
    requireDependencies();
    const songs = activeOwnerId ? filterDeleted(activeOwnerId, collection) : global.songModel.normalizeCollection(collection);
    const scope = saveScope(), known = lastSaved && lastSaved.scope === scope ? lastSaved.songs : null;
    const recoveryOwner = activeOwnerId || "guest";
    const recovery = global.libraryRecovery;
    // A cópia de segurança da versão anterior é um extra: se não couber, a música é salva assim mesmo.
    // Antes, uma falha aqui cancelava todo salvamento ("Não foi possível salvar a biblioteca...").
    if (recovery) {
      // Com a última lista gravada aqui, compara as duas no mesmo formato da memória (só as alteradas custam).
      // Sem ela (primeiro salvamento da sessão), lê do armazenamento como antes.
      const previous = known || (activeOwnerId && activeOwnerId !== legacyCandidateOwnerId
        ? ownerCaches()[activeOwnerId] || [] : global.storage.get(CURRENT_STORAGE_KEY, []));
      const before = known ? previous : forStorage(previous), after = known ? songs : forStorage(songs);
      const prepare = known ? (song) => forStorage([song])[0] : undefined;
      if (!recovery.beforeSave(recoveryOwner, before, after, prepare)) {
        if (!(recovery.shrink && recovery.shrink(recoveryOwner) && recovery.beforeSave(recoveryOwner, before, after, prepare))) {
          console.warn("Cópia de segurança local não coube; salvando a biblioteca sem ela.");
        }
      }
    }
    const remember = (saved) => { lastSaved = saved ? { scope, songs } : null; return saved; };
    if (confirmed && activeOwnerId && activeOwnerId !== legacyCandidateOwnerId && global.storage.setConfirmed) {
      lastSaved = null;
      const result = saveOwnerCache(activeOwnerId, songs, true);
      return result && typeof result.then === "function" ? result.then(remember) : remember(result);
    }
    const write = () => {
      if (activeOwnerId && activeOwnerId !== legacyCandidateOwnerId) return saveOwnerCache(activeOwnerId, songs);
      if (global.storage.setMany) {
        const saved = global.storage.setMany([[SEED_ONLY_KEY, false], [CURRENT_STORAGE_KEY, forStorage(songs)]]);
        if (saved) releaseLegacyCopy();
        return saved;
      }
      global.storage.set(SEED_ONLY_KEY, false);
      return persistCurrent(songs);
    };
    if (write()) return remember(true);
    // Armazenamento cheio: libera espaço só nas cópias de segurança antigas e tenta de novo.
    while (recovery && recovery.shrink && recovery.shrink(recoveryOwner)) {
      if (write()) return remember(true);
    }
    return remember(false);
  }

  function addOrReuse(collection, input, options) {
    requireDependencies();
    const songs = Array.isArray(collection) ? collection.slice() : [];
    const candidate = global.songModel.create(input, options);
    const duplicate = global.songModel.findDuplicate(songs, candidate);
    if (duplicate) {
      const enriched = global.songModel.enrich(duplicate, candidate, options);
      const index = songs.findIndex((song) => String(song.id) === String(duplicate.id));
      songs[index] = enriched;
      return { songs, song: enriched, created: false };
    }
    songs.push(candidate);
    return { songs, song: candidate, created: true };
  }

  function update(collection, id, changes, options) {
    requireDependencies();
    const songs = Array.isArray(collection) ? collection.slice() : [];
    const index = songs.findIndex((song) => String(song.id) === String(id));
    if (index === -1) return { songs, song: null };
    const now = (options && options.now) || new Date().toISOString();
    const updated = global.songModel.create({
      ...songs[index],
      ...changes,
      id: songs[index].id,
      createdAt: songs[index].createdAt,
      updatedAt: now
    }, { ...(options || {}), now });
    songs[index] = updated;
    return { songs, song: updated };
  }

  function remove(collection, id) {
    return (Array.isArray(collection) ? collection : []).filter((song) => String(song.id) !== String(id));
  }

  global.songRepository = Object.freeze({
    storageKey: CURRENT_STORAGE_KEY,
    legacyStorageKey: LEGACY_STORAGE_KEY,
    ownerCachesKey: OWNER_CACHES_KEY,
    ownerDeletionsKey: OWNER_DELETIONS_KEY,
    legacyOwnerKey: LEGACY_OWNER_KEY,
    seedOnlyKey: SEED_ONLY_KEY,
    hasStoredLibrary,
    load,
    save,
    activateOwner,
    deactivateOwner,
    confirmActiveOwner,
    declineActiveOwnerMigration, activeOwnerSongs,
    addOrReuse,
    update,
    remove,
    markDeleted,
    markDeletedMany,
    confirmDeleted,
    getDeletedClientIds: () => activeOwnerId ? [...deletedClientIds(activeOwnerId)] : [],
    getActiveOwnerId: () => activeOwnerId,
    purgeOwner,
    releaseLegacyCopy,
    getPendingDeletedClientIds: () => {
      if (!activeOwnerId) return [];
      const values = ownerDeletions()[activeOwnerId] || {};
      return Object.keys(values).filter((clientId) => !values[clientId] || typeof values[clientId] !== "object" || !values[clientId].confirmedAt);
    }
  });
})(window);
