// MANUTENÇÃO: Modelo dos eventos, permissões de membros e variantes de cada item do repertório.
// MANUTENÇÃO: O item do evento possui dados compartilhados e ajustes pessoais, distintos da música da playlist.
// MANUTENÇÃO: As verificações no cliente orientam a interface; o servidor também precisa autorizar a operação.
(function (global) {
  "use strict";

  const ROLES = Object.freeze(["Vocal", "Guitarra", "Violão", "Baixo", "Bateria", "Teclado", "Liderança", "Áudio", "Outra"]);

  function text(value) { return String(value == null ? "" : value).trim(); }
  function id(value, prefix) { return text(value) || prefix + "_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8); }

  function member(source, index) {
    const value = source || {};
    return {
      id: id(value.id, "member"),
      name: text(value.name) || "Membro " + (index + 1),
      role: text(value.role) || "Outra",
      avatarUrl: text(value.avatarUrl) || null,
      isCurrentUser: Boolean(value.isCurrentUser),
      isLeader: Boolean(value.isLeader)
    };
  }

  function repertoireEdit(source) {
    const value = source && typeof source === "object" ? source : {};
    return {
      title: text(value.title),
      artist: text(value.artist),
      key: text(value.key),
      capo: text(value.capo),
      view: ["summary", "chords", "combined", "lyrics"].includes(value.view) ? value.view : "summary",
      chordSheet: String(value.chordSheet == null ? "" : value.chordSheet),
      ...(text(value.chordSheetKey)?{chordSheetKey:text(value.chordSheetKey)}:{}),
      notes: text(value.notes),
      ...(value.songData&&typeof value.songData==='object'?{songData:JSON.parse(JSON.stringify(value.songData))}:{}),
      updatedAt: value.updatedAt || new Date().toISOString()
    };
  }

  function repertoireItem(source, index) {
    const value = typeof source === "object" && source !== null ? source : { songId: source };
    return {
      id: id(value.id, "repertoire"),
      songId: value.songId == null ? null : value.songId,
      order: Number.isFinite(Number(value.order)) ? Number(value.order) : index,
      shared: repertoireEdit(value.shared),
      personalEdits: Object.fromEntries(Object.entries(value.personalEdits && typeof value.personalEdits === "object" ? value.personalEdits : {}).map(([userId, edit]) => [text(userId), repertoireEdit(edit)]).filter(([userId]) => userId)),
      preparation: value.preparation && typeof value.preparation === "object" ? { ...value.preparation } : null
    };
  }

  function notification(source) {
    const value = source || {};
    return {
      id: id(value.id, "notification"),
      actorId: text(value.actorId),
      actorName: text(value.actorName) || "Alguém",
      kind: text(value.kind) || "event.updated",
      summary: text(value.summary) || "Atualizou o evento",
      songId: text(value.songId) || null,
      changeType: text(value.changeType) || null,
      before: Object.prototype.hasOwnProperty.call(value, "before") ? value.before : null,
      after: Object.prototype.hasOwnProperty.call(value, "after") ? value.after : null,
      affectedUsers: Array.isArray(value.affectedUsers) ? value.affectedUsers.map(String) : [],
      ...(value.beforeMembership === true ? { beforeMembership: true } : {}),
      createdAt: value.createdAt || new Date().toISOString()
    };
  }

  function eventLocation(source) {
    if (!source || typeof source !== "object") return null;
    const latitude = Number(source.latitude);
    const longitude = Number(source.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    return {
      name: text(source.name),
      formattedAddress: text(source.formattedAddress),
      street: text(source.street),
      streetNumber: text(source.streetNumber),
      district: text(source.district),
      city: text(source.city),
      state: text(source.state),
      postalCode: text(source.postalCode),
      country: text(source.country),
      latitude,
      longitude,
      placeId: text(source.placeId),
      provider: text(source.provider)
    };
  }

  function create(source) {
    const value = source || {};
    const legacySongs = Array.isArray(value.musicas) ? value.musicas : [];
    const repertoire = (Array.isArray(value.repertoire) ? value.repertoire : legacySongs).map(repertoireItem).sort((a, b) => a.order - b.order);
    let members = (Array.isArray(value.members) ? value.members : []).map(member);
    const requestedLeader = text(value.leaderId);
    const inferredLeader = members.find((item) => item.isLeader) || members.find((item) => /lider/i.test(item.role)) || members[0];
    const leaderId = members.some((item) => item.id === requestedLeader) ? requestedLeader : inferredLeader && inferredLeader.id || "";
    members = members.map((item) => ({ ...item, isLeader: Boolean(leaderId && item.id === leaderId) }));
    // Intenções locais de edição: só membros atuais, nunca permissões de liderança.
    const pendingMemberRoles = value.pendingMemberRoles && typeof value.pendingMemberRoles === "object"
      ? Object.entries(value.pendingMemberRoles).flatMap(([memberId, role]) =>
        typeof role === "string" && role.trim() && members.some(item => item.id === memberId) ? [[memberId, role.trim()]] : [])
      : [];
    return {
      id: id(value.id, "event"),
      photoUrl: typeof value.photoUrl==='string'?value.photoUrl:null,
      photoShared: value.photoShared===true,
      title: text(value.title) || "Novo evento",
      date: text(value.date),
      time: text(value.time),
      location: text(value.location),
      eventLocation: eventLocation(value.eventLocation),
      description: text(value.description),
      status: text(value.status) || 'active',
      bandId: text(value.bandId) || null,
      repertoire,
      musicas: repertoire.map((item) => item.songId),
      members,
      leaderId,
      ...(pendingMemberRoles.length ? { pendingMemberRoles: Object.fromEntries(pendingMemberRoles) } : {}),
      notifications: (Array.isArray(value.notifications) ? value.notifications : []).map(notification).slice(-50),
      remoteVersion: value.remoteVersion != null && Number.isFinite(Number(value.remoteVersion)) ? Number(value.remoteVersion) : null,
      syncState: ["synced", "pending", "error"].includes(value.syncState) ? value.syncState : "pending",
      pendingShared: value.pendingShared == null ? value.remoteVersion == null && value.syncState !== "synced" : Boolean(value.pendingShared),
      createdAt: value.createdAt || new Date().toISOString(),
      createdAtReliable: value.createdAtReliable === false ? false : Boolean(value.createdAt),
      updatedAt: value.updatedAt || new Date().toISOString()
    };
  }

  function normalizeCollection(values) { return (Array.isArray(values) ? values : []).map(create); }

  function withSharedChange(event, actor, kind, summary, evidence) {
    const normalized = create(event);
    const details = evidence && typeof evidence === "object" ? evidence : {};
    const notice = notification({ actorId: actor && actor.id, actorName: actor && actor.name, kind, summary, ...details });
    return create({ ...normalized, notifications: [...normalized.notifications, notice], updatedAt: notice.createdAt });
  }

  function canAccess(event, userId) {
    const normalized = create(event);
    return normalized.members.length === 0 || normalized.members.some((item) => String(item.id) === String(userId));
  }

  function isLeader(event, userId) {
    const normalized = create(event);
    return Boolean(normalized.leaderId && String(normalized.leaderId) === String(userId));
  }

  function canEditShared(event, userId) {
    return canAccess(event, userId) && isLeader(event, userId);
  }

  function requireMember(event, userId) {
    if (!canAccess(event, userId)) throw new Error("Somente integrantes podem editar este evento.");
  }

  function requireLeader(event, userId) {
    requireMember(event, userId);
    if (!isLeader(event, userId)) throw new Error("Somente o líder pode alterar o repertório compartilhado.");
  }

  function transferLeadership(event, actorId, nextLeaderId) {
    const normalized = create(event);
    requireLeader(normalized, actorId);
    const target = normalized.members.find((item) => String(item.id) === String(nextLeaderId));
    if (!target) throw new Error("Escolha um integrante válido para assumir a liderança.");
    if (String(target.id) === String(normalized.leaderId)) throw new Error("Este integrante já é o líder do evento.");
    return create({ ...normalized, leaderId: target.id, updatedAt: new Date().toISOString() });
  }

  function findRepertoireItem(event, itemId) {
    return event.repertoire.find((item) => String(item.id) === String(itemId));
  }

  const BAND_CONTENT_CHANGES = new Set(["STRUCTURE_CHANGED", "KEY_CHANGED", "CAPO_CHANGED"]);
  function bandChangedAfter(event, item, personalUpdatedAt) {
    const personalTime = Date.parse(personalUpdatedAt || "");
    if (!Number.isFinite(personalTime)) return false;
    const ids = new Set([String(item.songId)]);
    try { if (global.eventCollaboration) ids.add(String(global.eventCollaboration.toRemoteSongId(item.songId))); } catch (error) {}
    return (event.notifications || []).some((notice) => BAND_CONTENT_CHANGES.has(notice.changeType) &&
      notice.songId != null && ids.has(String(notice.songId)) && Date.parse(notice.createdAt || "") > personalTime);
  }

  function effectiveRepertoireItem(event, itemId, userId) {
    const normalized = create(event);
    const item = findRepertoireItem(normalized, itemId);
    if (!item) return null;
    return resolveEffectiveItem(normalized, item, userId);
  }

  // Para a lista, normaliza a escala uma vez, em vez de copiar todo o repertório por música.
  function effectiveRepertoireItems(event, userId) {
    const normalized = create(event);
    return normalized.repertoire.map(item => resolveEffectiveItem(normalized, item, userId));
  }

  // Ao tocar numa linha, o chamador já resolveu o item. Copia só essa música,
  // mantendo a mesma janela de avisos que create() usa para a prioridade da banda.
  function effectiveResolvedItem(event, item, userId) {
    const normalized = repertoireItem(item, 0);
    const notifications = normalized.personalEdits[String(userId)] && Array.isArray(event.notifications)
      ? event.notifications.slice(-50).map(notification) : [];
    return resolveEffectiveItem({ notifications }, normalized, userId);
  }

  function resolveEffectiveItem(normalized, item, userId) {
    const stored = item.personalEdits[String(userId)] || null;
    // "Editar na versão da banda" tem que chegar na banda: se o líder alterou a música (resumo,
    // tom ou capo) depois da versão pessoal desta pessoa, vale a versão da banda. Se a pessoa
    // ajustar de novo depois disso, a versão dela volta a valer.
    const personal = stored && !bandChangedAfter(normalized, item, stored.updatedAt) ? stored : null;
    return {
      ...item,
      effective: {
        title: personal ? personal.title : item.shared.title,
        artist: personal ? personal.artist : item.shared.artist,
        key: personal ? personal.key : item.shared.key,
        capo: personal ? personal.capo : item.shared.capo,
        view: personal ? personal.view : item.shared.view,
        chordSheet: personal ? personal.chordSheet : item.shared.chordSheet,
        ...(personal?{chordSheetKey:personal.chordSheetKey||personal.key}:item.shared.chordSheetKey?{chordSheetKey:item.shared.chordSheetKey}:{}),
        notes: personal ? personal.notes : item.shared.notes,
        songData: personal?.songData || item.shared.songData || null,
        scope: personal ? "personal" : "shared"
      }
    };
  }

  function applyPersonalEdit(event, itemId, userId, changes) {
    const normalized = create(event);
    requireMember(normalized, userId);
    if (!findRepertoireItem(normalized, itemId)) throw new Error("A música não pertence a este repertório.");
    return create({
      ...normalized,
      repertoire: normalized.repertoire.map((item) => String(item.id) !== String(itemId) ? item : {
        ...item,
        personalEdits: { ...item.personalEdits, [String(userId)]: repertoireEdit({...item.personalEdits[String(userId)],...changes}) }
      })
    });
  }

  function clearPersonalEdit(event, itemId, userId) {
    const normalized = create(event);
    requireMember(normalized, userId);
    return create({
      ...normalized,
      repertoire: normalized.repertoire.map((item) => {
        if (String(item.id) !== String(itemId)) return item;
        const personalEdits = { ...item.personalEdits };
        delete personalEdits[String(userId)];
        return { ...item, personalEdits };
      })
    });
  }

  function applySharedEdit(event, itemId, actorId, changes) {
    const normalized = create(event);
    requireLeader(normalized, actorId);
    if (!findRepertoireItem(normalized, itemId)) throw new Error("A música não pertence a este repertório.");
    return create({
      ...normalized,
      repertoire: normalized.repertoire.map((item) => String(item.id) !== String(itemId) ? item : {
        ...item,
        shared: repertoireEdit({...item.shared,...changes})
      })
    });
  }

  function migrateCurrentUser(event, currentUser, legacyIds) {
    const normalized = create(event);
    if (!currentUser || !currentUser.id) return normalized;
    const aliases = new Set((Array.isArray(legacyIds) ? legacyIds : []).map(String));
    aliases.add("local-user");
    const currentId = String(currentUser.id);
    const pendingMemberRoles = new Map(Object.entries(normalized.pendingMemberRoles || {}));
    let replaced = false;
    const members = normalized.members.map((item) => {
      const legacy = item.isCurrentUser || aliases.has(String(item.id));
      if (!legacy || replaced) return item;
      replaced = true;
      if (pendingMemberRoles.has(item.id) && item.id !== currentId) {
        pendingMemberRoles.set(currentId, pendingMemberRoles.get(item.id));
        pendingMemberRoles.delete(item.id);
      }
      return { ...item, ...currentUser, id: currentId, role: item.role, isCurrentUser: true };
    });
    const hasCurrent = members.some((item) => String(item.id) === currentId);
    if (!hasCurrent && normalized.members.length === 0) members.push({ ...member(currentUser, 0), id: currentId, isCurrentUser: true, isLeader: true });
    const oldLeader = aliases.has(String(normalized.leaderId));
    return create({
      ...normalized,
      leaderId: oldLeader || !normalized.leaderId ? currentId : normalized.leaderId,
      members,
      pendingMemberRoles: Object.fromEntries(pendingMemberRoles),
      repertoire: normalized.repertoire.map((item) => {
        const personalEdits = { ...item.personalEdits };
        for (const alias of aliases) {
          if (alias !== currentId && personalEdits[alias] && !personalEdits[currentId]) personalEdits[currentId] = personalEdits[alias];
          if (alias !== currentId) delete personalEdits[alias];
        }
        return { ...item, personalEdits };
      })
    });
  }

  global.eventModel = Object.freeze({ ROLES, create, normalizeCollection, withSharedChange, canAccess, isLeader, canEditShared, requireMember, requireLeader, transferLeadership, effectiveRepertoireItem, effectiveRepertoireItems, effectiveResolvedItem, applyPersonalEdit, clearPersonalEdit, applySharedEdit, migrateCurrentUser });
})(window);
