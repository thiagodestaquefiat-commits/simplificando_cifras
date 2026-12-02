// MANUTENÇÃO: Persistência e migração de eventos locais com separação por identidade.
// MANUTENÇÃO: Recebe modelos normalizados; não substitui a autorização do servidor nas operações compartilhadas.
(function (global) {
  "use strict";

  const STORAGE_KEY = "sc_events_v1";
  const LEGACY_KEY = "cifras_setlists_v1";
  const OWNER_CACHES_KEY = "sc_personal_event_caches_v1";
  const LEGACY_OWNER_KEY = "sc_legacy_events_owner_v1";
  const LEGACY_MIGRATIONS_KEY = "sc_legacy_event_migrations_v1";
  let activeOwnerId = null;
  let legacyCandidateOwnerId = null;
  let legacyCandidateIds = [];
  let storedEventsExistedAtBoot = false;
  let recoveredOwnerCacheAtBoot = false;

  function recoverOwnerCaches() {
    const caches = ownerCaches();
    let recovered = [];
    for (const events of Object.values(caches)) {
      if (Array.isArray(events)) recovered = mergeRemote(recovered, events);
    }
    return global.eventModel.normalizeCollection(recovered);
  }

  function requireDependencies() {
    if (!global.storage || !global.eventModel) throw new Error("storage e eventModel são obrigatórios.");
  }

  function load(fallback, identity) {
    requireDependencies();
    const current = global.storage.get(STORAGE_KEY, null);
    if (Array.isArray(current)) {
      storedEventsExistedAtBoot = true;
      const values = global.eventModel.normalizeCollection(current).map((event) => identity && identity.user ? global.eventModel.migrateCurrentUser(event, identity.user, identity.legacyUserIds) : event);
      global.storage.set(STORAGE_KEY, values);
      if (!values.length) {
        const recovered = recoverOwnerCaches();
        if (recovered.length) { recoveredOwnerCacheAtBoot = true; return recovered; }
      }
      return values;
    }
    const legacy = global.storage.get(LEGACY_KEY, fallback || []);
    storedEventsExistedAtBoot = Array.isArray(legacy) && legacy.length > 0;
    const migrated = global.eventModel.normalizeCollection(legacy).map((event) => identity && identity.user ? global.eventModel.migrateCurrentUser(event, identity.user, identity.legacyUserIds) : event);
    global.storage.set(STORAGE_KEY, migrated);
    if (!migrated.length) {
      const recovered = recoverOwnerCaches();
      if (recovered.length) { recoveredOwnerCacheAtBoot = true; return recovered; }
    }
    return migrated;
  }

  function ownerCaches() {
    const value = global.storage.get(OWNER_CACHES_KEY, {});
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function saveOwnerCache(ownerId, events, confirmed = false) {
    const normalized = global.eventModel.normalizeCollection(events);
    if (confirmed && global.storage.setConfirmed) {
      return global.storage.setConfirmed(OWNER_CACHES_KEY, latest => ({ ...(latest || {}), [String(ownerId)]: normalized }));
    }
    const caches = ownerCaches();
    caches[String(ownerId)] = normalized;
    return global.storage.set(OWNER_CACHES_KEY, caches);
  }

  function migratedLegacyIds(ownerId) {
    const state = global.storage.get(LEGACY_MIGRATIONS_KEY, {});
    const values = state && typeof state === "object" && !Array.isArray(state) ? state[String(ownerId)] : [];
    return new Set(Array.isArray(values) ? values.map(String) : []);
  }

  function confirmLegacyIds(ownerId, ids) {
    const state = global.storage.get(LEGACY_MIGRATIONS_KEY, {});
    const safe = state && typeof state === "object" && !Array.isArray(state) ? state : {};
    safe[String(ownerId)] = Array.from(new Set([...(Array.isArray(safe[String(ownerId)]) ? safe[String(ownerId)].map(String) : []), ...ids.map(String)]));
    return global.storage.set(LEGACY_MIGRATIONS_KEY, safe);
  }

  function activateOwner(ownerId, currentEvents, currentUser, legacyIds) {
    requireDependencies();
    const nextOwner = String(ownerId || "").trim();
    if (!nextOwner) return { events: global.eventModel.normalizeCollection(currentEvents), migrationCandidate: false, ownerId: null };
    if (activeOwnerId && activeOwnerId !== nextOwner && activeOwnerId !== legacyCandidateOwnerId) saveOwnerCache(activeOwnerId, currentEvents);
    activeOwnerId = nextOwner;
    const caches = ownerCaches();
    const reservedOwner = String(global.storage.get(LEGACY_OWNER_KEY, "") || "").trim();
    const stored = global.storage.get(STORAGE_KEY, null);
    const legacy = global.storage.get(LEGACY_KEY, null);
    const candidate = Array.isArray(stored) ? stored : Array.isArray(legacy) ? legacy : [];
    const mayClaimLegacy = (!reservedOwner || reservedOwner === nextOwner) && storedEventsExistedAtBoot && candidate.length;
    const migratedIds = migratedLegacyIds(nextOwner);
    const migrated = mayClaimLegacy
      ? global.eventModel.normalizeCollection(candidate).map((event) => global.eventModel.migrateCurrentUser(event, currentUser, legacyIds)).filter((event) => !migratedIds.has(String(event.id)))
      : [];
    if (Array.isArray(caches[nextOwner])) {
      const ownerCache = global.eventModel.normalizeCollection(caches[nextOwner]);
      const cached = !ownerCache.length && recoveredOwnerCacheAtBoot
        ? global.eventModel.normalizeCollection(currentEvents)
        : ownerCache;
      if (migrated.length) {
        if (!reservedOwner) global.storage.set(LEGACY_OWNER_KEY, nextOwner);
        legacyCandidateOwnerId = nextOwner;
        legacyCandidateIds = migrated.map((event) => String(event.id));
        return { events: mergeRemote(migrated, cached), migrationCandidate: true, ownerId: nextOwner };
      }
      legacyCandidateOwnerId = null;
      legacyCandidateIds = [];
      return { events: cached, migrationCandidate: false, ownerId: nextOwner };
    }
    if (migrated.length) {
      if (!reservedOwner) global.storage.set(LEGACY_OWNER_KEY, nextOwner);
      legacyCandidateOwnerId = nextOwner;
      legacyCandidateIds = migrated.map((event) => String(event.id));
      return { events: migrated, migrationCandidate: true, ownerId: nextOwner };
    }
    if (recoveredOwnerCacheAtBoot) {
      return { events: global.eventModel.normalizeCollection(currentEvents), migrationCandidate: false, ownerId: nextOwner };
    }
    legacyCandidateOwnerId = null;
    legacyCandidateIds = [];
    return { events: [], migrationCandidate: false, ownerId: nextOwner };
  }

  function confirmActiveOwner(events) {
    if (!activeOwnerId) return false;
    const saved = saveOwnerCache(activeOwnerId, events);
    const migrationSaved = !legacyCandidateIds.length || confirmLegacyIds(activeOwnerId, legacyCandidateIds);
    if (saved && migrationSaved) {
      global.storage.set(LEGACY_OWNER_KEY, activeOwnerId);
      legacyCandidateOwnerId = null;
      legacyCandidateIds = [];
    }
    return saved && migrationSaved;
  }

  function deactivateOwner(currentEvents) {
    if (activeOwnerId && Array.isArray(currentEvents) && activeOwnerId !== legacyCandidateOwnerId) {
      saveOwnerCache(activeOwnerId, currentEvents);
    }
    activeOwnerId = null;
    legacyCandidateOwnerId = null;
    legacyCandidateIds = [];
    global.storage.set(STORAGE_KEY, []);
    global.storage.set(LEGACY_KEY, []);
    return [];
  }

  // Sair da conta: apaga do aparelho os eventos DESTA conta (a cópia oficial está na nuvem).
  function purgeOwner(ownerId) {
    const owner = String(ownerId || "").trim();
    if (!owner || activeOwnerId === owner) return false;
    const caches = ownerCaches();
    if (Object.prototype.hasOwnProperty.call(caches, owner)) {
      delete caches[owner];
      if (!global.storage.set(OWNER_CACHES_KEY, caches)) return false;
    }
    if (String(global.storage.get(LEGACY_OWNER_KEY, "") || "") === owner) global.storage.set(LEGACY_OWNER_KEY, "");
    return true;
  }

  function save(events, { confirmed = false } = {}) {
    requireDependencies();
    const normalized = global.eventModel.normalizeCollection(events);
    if (activeOwnerId && activeOwnerId !== legacyCandidateOwnerId) return saveOwnerCache(activeOwnerId, normalized, confirmed);
    if (global.storage.setMany) return global.storage.setMany([[STORAGE_KEY, normalized], [LEGACY_KEY, normalized]]);
    const currentSaved = global.storage.set(STORAGE_KEY, normalized);
    const legacySaved = global.storage.set(LEGACY_KEY, normalized);
    return currentSaved && legacySaved;
  }

  function upsert(events, candidate) {
    const normalized = global.eventModel.create(candidate);
    const values = global.eventModel.normalizeCollection(events);
    const index = values.findIndex((item) => String(item.id) === String(normalized.id));
    if (index < 0) values.push(normalized); else values[index] = normalized;
    return { events: values, event: normalized, created: index < 0 };
  }

  function remove(events, eventId) {
    return global.eventModel.normalizeCollection(events).filter((item) => String(item.id) !== String(eventId));
  }

  function upsertShared(events, candidate, actor) {
    const values = global.eventModel.normalizeCollection(events);
    const current = values.find((item) => String(item.id) === String(candidate && candidate.id));
    const normalized = global.eventModel.create(candidate);
    if (current) global.eventModel.requireLeader(current, actor && actor.id);
    else if (!global.eventModel.isLeader(normalized, actor && actor.id)) throw new Error("O criador precisa ser o líder inicial do evento.");
    return upsert(values, normalized);
  }

  function removeShared(events, eventId, actor) {
    const current = global.eventModel.normalizeCollection(events).find((item) => String(item.id) === String(eventId));
    if (!current) return global.eventModel.normalizeCollection(events);
    global.eventModel.requireLeader(current, actor && actor.id);
    return remove(events, eventId);
  }

  function preserveSongCopies(local,remote){
    if(!local)return remote;
    const operations=global.eventCollaboration?.readPersonalQueue?.()||[];
    const auth=global.appAuth?.getState?.(),userId=auth?.authenticated?auth.user?.id:global.eventCollaboration?.readIdentity?.()?.user?.id;
    return global.eventModel.create({...remote,repertoire:remote.repertoire.map(item=>{
      const old=local.repertoire.find(value=>String(value.id)===String(item.id)&&String(value.songId)===String(item.songId));
      if(!old)return item;
      const next={...item,shared:{...item.shared,...(!item.shared.songData&&old.shared.songData?{songData:old.shared.songData}:{})}};
      const queued=operations.find(op=>String(op.eventId)===String(remote.id)&&String(op.itemId)===String(item.id));
      if(queued&&userId){next.personalEdits={...next.personalEdits};if(queued.action==='delete')delete next.personalEdits[String(userId)];else next.personalEdits[String(userId)]=queued.changes;}
      return next;
    })});
  }
  function mergeRemote(events, remoteEvents) {
    const values = global.eventModel.normalizeCollection(events);
    for (const remote of global.eventModel.normalizeCollection(remoteEvents)) {
      const index = values.findIndex((item) => String(item.id) === String(remote.id));
      if (index < 0) values.push(remote);
      // Alteração do líder ainda não enviada: nunca troca pelo servidor (perderia o repertório).
      else if (values[index].syncState === "pending" && values[index].pendingShared) continue;
      else if (values[index].syncState !== "pending" || remote.remoteVersion >= (values[index].remoteVersion || 0)) values[index] = preserveSongCopies(values[index],remote);
    }
    return values;
  }

  function reconcileRemote(events, remoteEvents) {
    const local = global.eventModel.normalizeCollection(events);
    const remote = global.eventModel.normalizeCollection(remoteEvents).map(value=>preserveSongCopies(events.find(e=>String(e.id)===String(value.id)),value));
    // Uma resposta vazia pode representar indisponibilidade ou sessão ainda em
    // restauração. Nunca esconda o único cache conhecido do usuário nesse caso.
    if (!remote.length && local.length) return local;
    const localPending = local.filter((event) => event.syncState === "pending" || event.remoteVersion == null);
    return mergeRemote(localPending, remote);
  }

  async function uploadMigrationCandidates(events, remoteEvents, upload, onFailure) {
    const local = global.eventModel.normalizeCollection(events);
    const remoteIds = new Set(global.eventModel.normalizeCollection(remoteEvents).map((event) => String(event.id)));
    const uploaded = [];
    const failures = [];
    for (const event of local) {
      const eventId = String(event.id);
      if (remoteIds.has(eventId)) continue;
      try {
        const result = await upload(event);
        uploaded.push(result);
        remoteIds.add(eventId);
      } catch (error) {
        const failure = {
          eventId,
          status: Number(error && error.status) || 0,
          code: String(error && error.code || "erro_colaboracao"),
          message: String(error && error.message || "Não foi possível sincronizar o evento."),
          requestId: String(error && error.requestId || "")
        };
        failures.push(failure);
        if (typeof onFailure === "function") onFailure(failure);
      }
    }
    return { uploaded, failures };
  }

  global.eventRepository = Object.freeze({ getActiveOwnerId:()=>activeOwnerId, purgeOwner, storageKey: STORAGE_KEY, legacyKey: LEGACY_KEY, ownerCachesKey: OWNER_CACHES_KEY, legacyOwnerKey: LEGACY_OWNER_KEY, legacyMigrationsKey: LEGACY_MIGRATIONS_KEY, load, save, activateOwner, deactivateOwner, confirmActiveOwner, upsert, remove, upsertShared, removeShared, mergeRemote, reconcileRemote, uploadMigrationCandidates });
})(window);
