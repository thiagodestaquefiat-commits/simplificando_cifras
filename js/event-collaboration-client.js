// MANUTENÇÃO: Cliente HTTP das operações de eventos, integrantes e ajustes pessoais.
// MANUTENÇÃO: Identidades e filas offline pertencem à conta ativa; não reutilize uma fila entre usuários.
// MANUTENÇÃO: A confirmação do servidor e a gravação local são etapas diferentes.
(function (global) {
  "use strict";

  const IDENTITY_KEY = "sc_collaboration_identity_v1";
  const PERSONAL_QUEUE_KEY = "sc_collaboration_personal_queue_v1";
  const DELETE_QUEUE_KEY = "sc_collaboration_event_delete_queue_v1";

  function generatedId() {
    const value = global.crypto && typeof global.crypto.randomUUID === "function" ? global.crypto.randomUUID().replace(/-/g, "") : Date.now().toString(36) + Math.random().toString(36).slice(2);
    return "user_" + value;
  }

  function readIdentity() {
    const value = global.storage && global.storage.get(IDENTITY_KEY, null);
    return value && value.user && value.user.id ? value : null;
  }

  function personalQueueOwner() {
    const state = global.appAuth && global.appAuth.getState && global.appAuth.getState();
    const token = global.appAuth && global.appAuth.getAccessToken && global.appAuth.getAccessToken();
    return token && state && state.user && state.user.id ? 'account:' + state.user.id : 'local:' + (readIdentity() && readIdentity().user.id || 'guest');
  }

  function allPersonalOperations() {
    const value = global.storage && global.storage.get(PERSONAL_QUEUE_KEY, []);
    return Array.isArray(value) ? value : [];
  }

  function readPersonalQueue() {
    return allPersonalOperations().filter(item => item.ownerId === personalQueueOwner());
  }

  function queuePersonalOperation(eventId, itemId, action, changes) {
    const operation = {
      ownerId: personalQueueOwner(),
      eventId: String(eventId), itemId: String(itemId),
      action: action === "delete" ? "delete" : "upsert",
      changes: action === "delete" ? null : {
        title: String(changes && changes.title || ""), artist: String(changes && changes.artist || ""),
        key: String(changes && changes.key || ""), capo: String(changes && changes.capo || ""),
        chordSheet: String(changes && changes.chordSheet || ""), notes: String(changes && changes.notes || ""),
        ...(changes?.songData?{songData:JSON.parse(JSON.stringify(changes.songData))}:{})
      },
      queuedAt: new Date().toISOString()
    };
    const queue = allPersonalOperations().filter((item) => !(item.ownerId === operation.ownerId && String(item.eventId) === operation.eventId && String(item.itemId) === operation.itemId));
    queue.push(operation);
    return global.storage.set(PERSONAL_QUEUE_KEY, queue) !== false ? operation : null;
  }

  function clearPersonalOperation(eventId, itemId, ownerId = personalQueueOwner()) {
    const queue = allPersonalOperations().filter((item) => !(item.ownerId === ownerId && String(item.eventId) === String(eventId) && String(item.itemId) === String(itemId)));
    global.storage.set(PERSONAL_QUEUE_KEY, queue);
  }

  function ensureLocalIdentity(fallback) {
    const current = readIdentity();
    if (current) return current;
    const source = fallback && typeof fallback === "object" ? fallback : {};
    const legacyId = String(source.id || "local-user");
    const user = {
      id: legacyId === "local-user" ? generatedId() : legacyId,
      name: String(source.name || "Você").trim() || "Você",
      role: String(source.role || "Liderança").trim() || "Liderança",
      avatarUrl: source.avatarUrl || null
    };
    const identity = { user, accessToken: null, status: "local", legacyUserIds: legacyId === user.id ? [] : [legacyId] };
    global.storage.set(IDENTITY_KEY, identity);
    global.storage.set("sc_current_user_v1", user);
    return identity;
  }

  function endpoint(path) {
    if (!global.apiConfig || typeof global.apiConfig.collaborationEndpoint !== "function") return "";
    return global.apiConfig.collaborationEndpoint(path);
  }

  class CollaborationError extends Error {
    constructor(message, status, code, requestId, details) {
      super(message);
      this.name = "CollaborationError";
      this.status = Number(status) || 0;
      this.code = code || "erro_colaboracao";
      this.requestId = requestId == null ? "" : String(requestId);
      this.details = details && typeof details === "object" ? details : null;
      this.offline = this.status === 0;
    }
  }

  const REMOTE_IDENTIFIER = /^[A-Za-z0-9_.:-]{3,120}$/;
  const ENCODED_SONG_ID_PREFIX = "scid64_";

  function base64UrlEncode(value) {
    const bytes = new TextEncoder().encode(value);
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return global.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function base64UrlDecode(value) {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
    const binary = global.atob(padded);
    return new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
  }

  function toRemoteSongId(value) {
    if (value != null && typeof value !== "string" && !(typeof value === "number" && Number.isSafeInteger(value))) {
      throw new CollaborationError("Uma música do repertório possui identificador local incompatível.", 400, "song_id_local_incompativel");
    }
    const localId = String(value == null ? "" : value);
    if (REMOTE_IDENTIFIER.test(localId) && !localId.startsWith(ENCODED_SONG_ID_PREFIX)) return localId;
    if (!localId.trim()) throw new CollaborationError("Uma música do repertório não possui identificador.", 400, "song_id_ausente");
    const encoded = ENCODED_SONG_ID_PREFIX + base64UrlEncode(localId);
    if (!REMOTE_IDENTIFIER.test(encoded)) {
      throw new CollaborationError("Uma música do repertório possui identificador local incompatível.", 400, "song_id_local_incompativel");
    }
    return encoded;
  }

  function fromRemoteSongId(value) {
    const remoteId = String(value == null ? "" : value);
    if (!remoteId.startsWith(ENCODED_SONG_ID_PREFIX)) return value;
    try {
      const decoded = base64UrlDecode(remoteId.slice(ENCODED_SONG_ID_PREFIX.length));
      return decoded && toRemoteSongId(decoded) === remoteId ? decoded : value;
    } catch (_error) {
      return value;
    }
  }

  async function request(path, options) {
    const identity = readIdentity();
    const url = endpoint(path);
    if (!url) throw new CollaborationError("Backend colaborativo não configurado.", 0, "backend_indisponivel");
    const headers = { "Content-Type": "application/json", ...options && options.headers };
    const externalToken = global.appAuth && global.appAuth.getAccessToken && global.appAuth.getAccessToken();
    const accessToken = externalToken || identity && identity.accessToken;
    if (accessToken) headers.Authorization = "Bearer " + accessToken;
    let response;
    try {
      response = await global.fetch(url, { ...options, headers });
    } catch (_error) {
      throw new CollaborationError("Sem conexão com o backend colaborativo.", 0, "offline");
    }
    const body = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const error = body && body.erro || {};
      throw new CollaborationError(error.mensagem || "Não foi possível sincronizar o evento.", response.status, error.codigo, error.requestId, error.detalhes);
    }
    return body;
  }

  let registeredCache = null;
  const REGISTERED_TTL_MS = 5 * 60 * 1000;
  async function ensureRegistered(fallback) {
    let identity = readIdentity() || ensureLocalIdentity(fallback);
    if (global.appAuth && global.appAuth.getAccessToken && global.appAuth.getAccessToken()) {
      const subject=global.appAuth.getState?.().user?.id,key=subject?'sc_event_account_identity_v1:'+encodeURIComponent(subject):null;
      const token=global.appAuth.getAccessToken();
      // Thiago, 07/12/2026 (diagnóstico no celular): cada ação de escala perguntava "/me" de novo e, na
      // abertura, o mesmo pedido saía 3 vezes ao mesmo tempo (até 9 s com o servidor acordando). A resposta
      // vale por 5 minutos para a mesma conta e o mesmo token; pedidos simultâneos esperam o mesmo resultado.
      const fresh=registeredCache&&registeredCache.subject===subject&&registeredCache.token===token&&Date.now()-registeredCache.at<REGISTERED_TTL_MS;
      if(!fresh)registeredCache={subject,token,at:Date.now(),promise:(async()=>{
        try{
          if(global.navigator?.onLine===false)throw new CollaborationError('Sem conexão.',0,'offline');
          const remoteUser=await request("/me", { method: "GET" });
          if(key)global.storage.set(key,{subject,user:remoteUser});
          return remoteUser;
        }catch(error){
          const saved=key&&global.storage.get(key,null);
          if(!error.offline||saved?.subject!==subject||!saved.user?.id)throw error;
          return saved.user;
        }
      })()};
      const pending=registeredCache;
      let user;
      try{user=await pending.promise;}
      catch(error){if(registeredCache===pending)registeredCache=null;throw error;}
      // Authentication is not consent to transfer legacy ownership. Keep the
      // device identity untouched; use the authenticated identity only in memory.
      return { user, authSubject: subject, accessToken: null, status: "supabase", legacyUserIds: [] };
    }
    if (identity.accessToken) return identity;
    const response = await request("/users", {
      method: "POST",
      body: JSON.stringify({ id: identity.user.id, name: identity.user.name, avatarUrl: identity.user.avatarUrl })
    });
    identity = { ...identity, user: { ...identity.user, ...response.user }, accessToken: response.accessToken, status: "registered" };
    global.storage.set(IDENTITY_KEY, identity);
    global.storage.set("sc_current_user_v1", identity.user);
    return identity;
  }

  function toRemotePayload(event) {
    const normalized = global.eventModel.create(event);
    return {
      id: String(normalized.id),
      title: normalized.title,
      date: normalized.date,
      time: normalized.time,
      location: normalized.location,
      eventLocation: normalized.eventLocation,
      bandId: normalized.bandId,
      description: normalized.description,
      createdAt: normalized.createdAt,
      updatedAt: normalized.updatedAt,
      notifications: normalized.notifications,
      leaderId: String(normalized.leaderId),
      remoteVersion: normalized.remoteVersion,
      members: normalized.members.map((member) => ({ id: String(member.id), name: member.name, role: member.role, avatarUrl: member.avatarUrl })),
      repertoire: normalized.repertoire.map((item) => ({ id: String(item.id), songId: toRemoteSongId(item.songId), order: item.order, shared: item.shared }))
    };
  }

  function fromRemote(value) {
    const identity = readIdentity();
    const authState = global.appAuth && global.appAuth.getState && global.appAuth.getState();
    const userId = authState && authState.authenticated && authState.user
      ? String(authState.user.id)
      : identity && identity.user && String(identity.user.id);
    return global.eventModel.create({
      ...value,
      syncState: "synced",
      pendingShared: false,
      repertoire: (value.repertoire || []).map((item) => ({
        ...item,
        songId: fromRemoteSongId(item.songId),
        personalEdits: item.personal && userId ? { [userId]: item.personal } : {}
      }))
    });
  }

  async function listEvents(fallback) {
    await ensureRegistered(fallback);
    const body = await request("/events", { method: "GET" });
    return (body.events || []).map(fromRemote);
  }

  async function getEvent(eventId, fallback) {
    await ensureRegistered(fallback);
    return fromRemote(await request("/events/" + encodeURIComponent(eventId), { method: "GET" }));
  }

  async function saveEventPhoto(event, photoUrl, fallback){
    const owner=personalQueueOwner();
    await ensureRegistered(fallback);
    if(owner!==personalQueueOwner())throw new CollaborationError('A conta mudou. Reabra o evento.',409,'conta_alterada');
    return fromRemote(await request('/events/'+encodeURIComponent(event.id)+'/photo',{method:'PUT',body:JSON.stringify({photoUrl,remoteVersion:event.remoteVersion})}));
  }

  // Evento aberto: pergunta só a versão. Se a pergunta leve falhar por qualquer
  // motivo (servidor antigo sem esse endereço, navegador bloqueando, sem rede),
  // devolve null e o app usa o caminho completo de antes; tenta de novo em 5 min.
  let eventVersionRetryAt = 0;
  async function getEventVersion(eventId) {
    if (Date.now() < eventVersionRetryAt) return null;
    try {
      const body = await request("/events/" + encodeURIComponent(eventId) + "/version", { method: "GET" });
      const version = Number(body && body.remoteVersion);
      return Number.isFinite(version) ? version : null;
    } catch (error) {
      if (!(error && error.code === "evento_nao_encontrado")) eventVersionRetryAt = Date.now() + 5 * 60 * 1000;
      return null;
    }
  }

  async function requireEventSongData(){
    const body=await request('/capabilities');
    if(body?.eventSongData!==1)throw new CollaborationError('A cópia da música foi preservada localmente. A atualização do servidor é necessária para sincronizar.',404,'event_song_data_pending');
  }
  async function saveSharedEvent(event, fallback, options) {
    const owner=personalQueueOwner();
    if(event.repertoire?.some(item=>item.shared?.songData))await requireEventSongData();
    await ensureRegistered(fallback);
    if(owner!==personalQueueOwner())throw new CollaborationError('A conta mudou. Reabra o evento.',409,'conta_alterada');
    let normalized = global.eventModel.create(event);
    const send = (value) => request("/events" + (value.remoteVersion == null ? "" : "/" + encodeURIComponent(value.id)), {
      method: value.remoteVersion == null ? "POST" : "PUT",
      body: JSON.stringify({ ...toRemotePayload(value), legacyMigration: Boolean(options && options.legacyMigration) })
    });
    let body;
    try {
      body = await send(normalized);
    } catch (error) {
      // Quando alguém aceita um convite, a versão do evento sobe no servidor e o
      // repertório do líder era recusado em silêncio. Reaplica as alterações do
      // líder sobre a versão atual, mantendo os integrantes que estão no servidor.
      if (error.code !== "versao_desatualizada" || normalized.remoteVersion == null) throw error;
      const remote = fromRemote(await request("/events/" + encodeURIComponent(normalized.id), { method: "GET" }));
      if (owner !== personalQueueOwner() || String(remote.leaderId) !== String(normalized.leaderId)) throw error;
      // Aplique papéis editados só a quem ainda está no evento, sem desfazer entradas ou saídas.
      const changes = normalized.pendingMemberRoles || {};
      const members = remote.members.map(member => Object.prototype.hasOwnProperty.call(changes, member.id)
        ? { ...member, role: changes[member.id] } : member);
      normalized = global.eventModel.create({ ...normalized, members, remoteVersion: remote.remoteVersion });
      body = await send(normalized);
    }
    if (global.syncRealtime) global.syncRealtime.publishEvent(body.id || normalized.id);
    return fromRemote(body);
  }

  async function createInvitation(eventId, name, role) {
    if (!global.appAuth || !global.appAuth.getAccessToken || !global.appAuth.getAccessToken()) {
      throw new CollaborationError("Entre com sua conta para convidar integrantes.", 403, "login_necessario");
    }
    return request("/events/" + encodeURIComponent(eventId) + "/invitations", {
      method: "POST", body: JSON.stringify({ name, role })
    });
  }

  async function invitationRequest(path, options) {
    const owner = global.appAuth?.getState?.().user?.id;
    if (!owner || !global.appAuth?.getAccessToken?.()) throw new CollaborationError("Entre com sua conta para acessar os convites.",403,"login_necessario");
    const result = await request(path, options);
    if (global.appAuth?.getState?.().user?.id !== owner) throw new CollaborationError("A conta foi alterada. Tente novamente.",409,"conta_alterada");
    return result;
  }
  const searchUsers = (query, offset=0, role='') => invitationRequest('/directory/users?q='+encodeURIComponent(query)+'&offset='+encodeURIComponent(offset)+(role?'&role='+encodeURIComponent(role):''));
  async function inviteUser(eventId,userId,role){
    const body=await invitationRequest('/events/'+encodeURIComponent(eventId)+'/direct-invitations',{method:'POST',body:JSON.stringify({userId,role})});
    try{global.dispatchEvent?.(new CustomEvent('roudy-event-invited',{detail:{eventId:String(eventId)}}));}catch(_){}
    return body;
  }
  const pushPublicKey = () => invitationRequest('/push/public-key');
  const savePushSubscription = subscription => invitationRequest('/push/subscriptions',{method:'POST',body:JSON.stringify(subscription)});
  const removePushSubscription = endpoint => invitationRequest('/push/subscriptions',{method:'DELETE',body:JSON.stringify({endpoint})});
  const listEventInvitations = eventId => invitationRequest('/events/'+encodeURIComponent(eventId)+'/direct-invitations');
  const listInvitations = () => invitationRequest('/direct-invitations');
  const getUsername = () => invitationRequest('/me/username');
  const checkUsername = username => invitationRequest('/usernames/availability?username='+encodeURIComponent(username));
  const claimUsername = username => invitationRequest('/me/username',{method:'POST',body:JSON.stringify({username})});
  async function respondInvitation(id,action){
    const body=await invitationRequest('/direct-invitations/'+encodeURIComponent(id)+'/respond',{method:'POST',body:JSON.stringify({action})});
    if(body?.event){global.syncRealtime?.publishEvent(body.event.id);return {event:fromRemote(body.event)};}
    return body;
  }

  async function transferLeadership(event, nextLeaderId, fallback) {
    await ensureRegistered(fallback);
    const body = await request("/events/" + encodeURIComponent(event.id) + "/leader", {
      method: "PATCH",
      body: JSON.stringify({ leaderId: String(nextLeaderId), remoteVersion: event.remoteVersion })
    });
    if (global.syncRealtime) global.syncRealtime.publishEvent(event.id);
    return fromRemote(body);
  }

  async function acceptInvitation(token) {
    if (!global.appAuth || !global.appAuth.getAccessToken || !global.appAuth.getAccessToken()) {
      throw new CollaborationError("Entre com sua conta para aceitar o convite.", 403, "login_necessario");
    }
    const event = await request("/invitations/" + encodeURIComponent(token) + "/accept", { method: "POST" });
    if (global.syncRealtime) global.syncRealtime.publishEvent(event.id);
    return fromRemote(event);
  }

  async function saveSharedItem(event, itemId, changes, fallback) {
    const owner=personalQueueOwner();
    if(changes.songData)await requireEventSongData();
    await ensureRegistered(fallback);
    if(owner!==personalQueueOwner())throw new CollaborationError('A conta mudou. Reabra o evento.',409,'conta_alterada');
    const body = await request("/events/" + encodeURIComponent(event.id) + "/repertoire/" + encodeURIComponent(itemId) + "/shared", {
      method: "PATCH",
      body: JSON.stringify({ ...changes, remoteVersion: event.remoteVersion })
    });
    if (global.syncRealtime) global.syncRealtime.publishEvent(event.id);
    return fromRemote(body);
  }

  async function savePersonalItem(event, itemId, changes, fallback) {
    const owner=personalQueueOwner();
    if(changes.songData)await requireEventSongData();
    await ensureRegistered(fallback);
    if(owner!==personalQueueOwner())throw new CollaborationError('A conta mudou. Reabra o evento.',409,'conta_alterada');
    const body = await request("/events/" + encodeURIComponent(event.id) + "/repertoire/" + encodeURIComponent(itemId) + "/personal", {
      method: "PUT",
      body: JSON.stringify(changes)
    });
    clearPersonalOperation(event.id, itemId);
    if (global.syncRealtime) global.syncRealtime.publishPersonalEvent(event.id);
    return fromRemote(body);
  }

  async function clearPersonalItem(event, itemId, fallback) {
    await ensureRegistered(fallback);
    const body = await request("/events/" + encodeURIComponent(event.id) + "/repertoire/" + encodeURIComponent(itemId) + "/personal", { method: "DELETE" });
    clearPersonalOperation(event.id, itemId);
    if (global.syncRealtime) global.syncRealtime.publishPersonalEvent(event.id);
    return fromRemote(body);
  }

  async function markSongAsReviewed(receipt, fallback) {
    await ensureRegistered(fallback);
    return request("/events/" + encodeURIComponent(receipt.eventId) + "/repertoire/" + encodeURIComponent(receipt.repertoireItemId) + "/review", {
      method: "POST",
      body: JSON.stringify({ clientReceiptId: receipt.clientReceiptId, expectedRevision: receipt.reviewedRevision, reviewedAt: receipt.reviewedAt })
    });
  }

  async function listContextAcknowledgements() {
    return request("/context-acknowledgements", { method: "GET" });
  }

  async function acknowledgeContextAction(value) {
    return request("/context-acknowledgements", {
      method: "POST",
      body: JSON.stringify({ fingerprint: value.fingerprint, eventId: value.eventId, actionType: value.actionType, acknowledgedAt: value.acknowledgedAt })
    });
  }

  async function flushPersonalQueue(fallback) {
    const ownerId = personalQueueOwner();
    await ensureRegistered(fallback);
    if (ownerId !== personalQueueOwner()) return [];
    const synchronized = [];
    for (const operation of readPersonalQueue()) {
      if (ownerId !== personalQueueOwner()) break;
      if(operation.changes?.songData)await requireEventSongData();
      if (ownerId !== personalQueueOwner()) break;
      const path = "/events/" + encodeURIComponent(operation.eventId) + "/repertoire/" + encodeURIComponent(operation.itemId) + "/personal";
      let body;
      try {
        body = await request(path, operation.action === "delete" ? { method: "DELETE" } : { method: "PUT", body: JSON.stringify(operation.changes) });
      } catch (error) {
        // Ajuste pessoal de uma música que não existe mais na escala (ou escala apagada): não há onde salvar.
        // Antes ficava na fila e era reenviado para sempre, com erro 404 a cada sincronização (07/12/2026).
        if (ownerId === personalQueueOwner() && (error.code === "item_nao_encontrado" || error.code === "evento_nao_encontrado")) {
          clearPersonalOperation(operation.eventId, operation.itemId, ownerId);
          continue;
        }
        throw error;
      }
      if (ownerId !== personalQueueOwner()) break;
      clearPersonalOperation(operation.eventId, operation.itemId, ownerId);
      if (global.syncRealtime) global.syncRealtime.publishPersonalEvent(operation.eventId);
      synchronized.push(fromRemote(body));
    }
    return synchronized;
  }

  async function deleteEvent(event, fallback) {
    await ensureRegistered(fallback);
    await request("/events/" + encodeURIComponent(event.id), { method: "DELETE" });
    if (global.syncRealtime) global.syncRealtime.publishEvent(event.id);
    return true;
  }

  async function leaveEvent(eventId, fallback) {
    await ensureRegistered(fallback);
    await request("/events/" + encodeURIComponent(eventId) + "/members/me", { method: "DELETE" });
    if (global.syncRealtime) global.syncRealtime.publishEvent(eventId);
    return true;
  }

  function queueEventDeletion(eventId) {
    const state = global.appAuth && global.appAuth.getState && global.appAuth.getState();
    const ownerId = String(state && state.user && state.user.id || "").trim();
    if (!ownerId) return false;
    const queues = global.storage.get(DELETE_QUEUE_KEY, {});
    const safe = queues && typeof queues === "object" && !Array.isArray(queues) ? queues : {};
    safe[ownerId] = Array.from(new Set([...(Array.isArray(safe[ownerId]) ? safe[ownerId] : []), String(eventId)]));
    return global.storage.set(DELETE_QUEUE_KEY, safe);
  }

  async function flushEventDeletionQueue() {
    const state = global.appAuth && global.appAuth.getState && global.appAuth.getState();
    const ownerId = String(state && state.user && state.user.id || "").trim();
    if (!ownerId) return [];
    const queues = global.storage.get(DELETE_QUEUE_KEY, {}), pending = Array.isArray(queues && queues[ownerId]) ? queues[ownerId] : [];
    const completed = [];
    for (const eventId of pending) {
      try { await request("/events/" + encodeURIComponent(eventId), { method: "DELETE" }); }
      catch (error) { if (error.status !== 404) throw error; }
      completed.push(String(eventId));
      if (global.syncRealtime) global.syncRealtime.publishEvent(eventId);
    }
    if (completed.length) {
      queues[ownerId] = pending.filter((eventId) => !completed.includes(String(eventId)));
      global.storage.set(DELETE_QUEUE_KEY, queues);
    }
    return completed;
  }

  function currentAccessToken() {
    return global.appAuth && global.appAuth.getAccessToken && global.appAuth.getAccessToken() || readIdentity() && readIdentity().accessToken || null;
  }

  global.eventCollaboration = Object.freeze({ identityKey: IDENTITY_KEY, personalQueueKey: PERSONAL_QUEUE_KEY, deleteQueueKey: DELETE_QUEUE_KEY, readIdentity, ensureLocalIdentity, ensureRegistered, listEvents, getEvent, getEventVersion, saveEventPhoto, saveSharedEvent, createInvitation, acceptInvitation, searchUsers, inviteUser, listInvitations, listEventInvitations, pushPublicKey, savePushSubscription, removePushSubscription, respondInvitation, getUsername, checkUsername, claimUsername, transferLeadership, saveSharedItem, savePersonalItem, clearPersonalItem, markSongAsReviewed, listContextAcknowledgements, acknowledgeContextAction, queuePersonalOperation, readPersonalQueue, flushPersonalQueue, deleteEvent, leaveEvent, queueEventDeletion, flushEventDeletionQueue, toRemotePayload, fromRemote, toRemoteSongId, fromRemoteSongId, currentAccessToken, CollaborationError });
})(window);
