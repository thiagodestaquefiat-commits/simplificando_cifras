// MANUTENÇÃO: Sessão via Supabase Auth (Google ou código por e-mail): inicialização, renovação e notificações de identidade.
// MANUTENÇÃO: O aplicativo recebe tokens de sessão, nunca senhas.
// MANUTENÇÃO: Logout com escopo local encerra esta sessão sem desconectar os outros aparelhos.
(function (global) {
  "use strict";

  let client = null;
  let session = null;
  let initializationPromise = null;
  let sdkPromise = null;
  let googleSignInPromise = null;
  let callbackExchangeAttempted = false;
  let offlineSession = false;
  let authSubscription = null;
  let config = { enabled: false, provider: "local" };
  const listeners = new Set();
  const profileAvatars = new Map();
  const CONFIG_KEY = "sc_public_auth_config_v1";
  const AUTH_REQUEST_TIMEOUT_MS = 5000;

  function withTimeout(promise, message, timeoutMs = AUTH_REQUEST_TIMEOUT_MS) {
    let timer = null;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = global.setTimeout(() => reject(new Error(message)), timeoutMs); })
    ]).finally(() => { if (timer != null) global.clearTimeout(timer); });
  }

  function safeError(error) {
    if (!error) return null;
    const message = String(error.message || error)
      .replace(/([?&](?:code|token|key)=)[^&\s]+/gi, "$1[redacted]")
      .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]");
    return {
      name: String(error.name || "Error"),
      message,
      code: error.code == null ? null : String(error.code),
      status: error.status == null ? null : Number(error.status)
    };
  }

  function emit() {
    const state = getState();
    listeners.forEach((listener) => { try { listener(state); } catch (_error) {} });
  }

  function getState() {
    const user = session && session.user;
    const metadata = user && user.user_metadata || {};
    // The provider picture is only the initial fallback. Restore the selected
    // photo by the authenticated subject, never by the previous active user.
    let savedAvatar,hasSavedAvatar=false;
    if(user){
      try{
        const profile=JSON.parse(global.localStorage.getItem('sc_account_profiles_v1')||'{}')?.[String(user.id)];
        if(profile&&Object.prototype.hasOwnProperty.call(profile,'avatarUrl')&&(profile.avatarUrl===null||String(profile.avatarUrl).startsWith('data:image/'))){savedAvatar=profile.avatarUrl;hasSavedAvatar=true;}
      }catch(_error){}
    }
    return {
      enabled: Boolean(config.enabled),
      authenticated: Boolean(user),
      error: config.error || null,
      user: user ? {
        id: String(user.id),
        name: String(metadata.full_name || metadata.name || user.email || "Usuário"),
        email: String(user.email || ""),
        avatarUrl: profileAvatars.has(String(user.id)) ? profileAvatars.get(String(user.id)) : hasSavedAvatar ? savedAvatar : metadata.avatar_url || metadata.picture || null,
        avatarSet: profileAvatars.has(String(user.id)) || hasSavedAvatar,
        location: String(metadata.location || '').trim().slice(0,120),
        instruments: Array.isArray(metadata.instruments)?metadata.instruments.filter(value=>typeof value==='string'&&value.length<=40).slice(0,20):[],
        role: "Liderança"
      } : null
    };
  }

  function callbackCode() {
    try { return new URL(global.location.href).searchParams.get("code"); }
    catch (_error) { return null; }
  }

  function cleanCallbackUrl() {
    if (!global.history || typeof global.history.replaceState !== "function") return;
    const url = new URL(global.location.href);
    ["code", "error", "error_code", "error_description"].forEach((name) => url.searchParams.delete(name));
    global.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  }

  function loadSdk() {
    if (global.supabase && global.supabase.createClient) return Promise.resolve();
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      let timer;
      const finish = error => {
        global.clearTimeout(timer);
        script.onload = script.onerror = null;
        if (error) { script.remove?.(); reject(error); } else resolve();
      };
      script.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js";
      script.async = true;
      script.onload = () => finish(global.supabase?.createClient ? null : new Error("Não foi possível carregar o serviço de login."));
      script.onerror = () => finish(new Error("Não foi possível carregar o serviço de login."));
      // Um download lento no celular não deve bloquear todas as tentativas seguintes.
      timer = global.setTimeout(() => finish(new Error("O serviço de login demorou demais para carregar.")), 15000);
      document.head.appendChild(script);
    }).finally(() => { sdkPromise = null; });
    return sdkPromise;
  }

  function sessionStorageKey(){return config.supabaseUrl?'sb-'+new URL(config.supabaseUrl).hostname.split('.')[0]+'-auth-token':null;}
  // Login só uma vez: a sessão salva no aparelho vale mesmo sem a configuração pública em memória
  // (servidor lento ou dormindo, cache da configuração vazio). Sem isso a pessoa já logada via o login de novo.
  function readSavedSession(key){
    try{const saved=key&&JSON.parse(global.localStorage.getItem(key)||'null');return saved?.access_token&&saved.user?.id?saved:null;}catch(_){return null;}
  }
  function findSavedSession(){
    const direct=config.enabled?readSavedSession(sessionStorageKey()):null;
    if(direct)return direct;
    try{const storage=global.localStorage;for(let index=0;index<storage.length;index+=1){const key=storage.key(index);if(/^sb-.+-auth-token$/.test(key||'')){const saved=readSavedSession(key);if(saved)return saved;}}}catch(_){/* sem armazenamento local: sem sessão salva */}
    return null;
  }
  function clearSavedSession(){
    // Sair apaga a sessão do aparelho mesmo quando ela foi restaurada sem a configuração pública.
    try{const storage=global.localStorage,key=config.enabled?sessionStorageKey():null;if(key)storage.removeItem(key);const stale=[];for(let index=0;index<storage.length;index+=1){const name=storage.key(index);if(/^sb-.+-auth-token$/.test(name||''))stale.push(name);}stale.forEach(name=>storage.removeItem(name));}catch(_){/* sem armazenamento local */}
  }
  function restoreOfflineSession(){
    const saved=findSavedSession();
    if(!saved)return false;
    // Leitura local da sessão existente, sem criar login nem renovar tokens.
    session=saved;offlineSession=true;emit();return true;
  }
  async function initializeOnce(forceRefresh, initialCallbackCode) {
    try {
      let cached = null;
      try { cached = global.localStorage && JSON.parse(global.localStorage.getItem(CONFIG_KEY) || "null"); } catch (_) { /* Cache indisponível não impede consultar a configuração pública. */ }
      if (!forceRefresh && cached && cached.enabled) config = cached;
      else {
        if (global.navigator && global.navigator.onLine === false) throw new Error("Conecte-se à internet para verificar o login.");
        const controller = typeof global.AbortController === "function" ? new global.AbortController() : null;
        const response = await withTimeout(global.fetch(global.apiConfig.authEndpoint("/config"), { headers: { Accept: "application/json" }, ...(controller ? { signal: controller.signal } : {}) }), "A verificação do login demorou demais.").catch((error) => { controller?.abort(); throw error; });
        if (!response.ok) throw new Error("Configuração de login indisponível.");
        config = await response.json();
        if (config.enabled && global.localStorage) { try { global.localStorage.setItem(CONFIG_KEY, JSON.stringify(config)); } catch (_) { /* Cache é opcional para iniciar um login online. */ } }
      }
      config = { ...config, error: null };
      if (!config.enabled) { emit(); return getState(); }
      if(global.navigator?.onLine===false){if(restoreOfflineSession())scheduleOfflineRetry();return getState();}
      // Abrir o app com login válido salvo: entra na hora com a sessão do aparelho e carrega o serviço de login
      // (≈1,5-2,3 s de processamento no celular, diagnóstico 09/12/2026) só depois que a tela já respondeu.
      if(!sdkDeferred&&!initialCallbackCode&&!forceRefresh&&deferSdkLoad()){sdkDeferred=true;return getState();}
      sdkDeferred=true;
      await loadSdk();
      const code = initialCallbackCode;
      if (!client) {
        client = global.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: "pkce" } });
        const subscription=client.auth.onAuthStateChange((_event, nextSession) => {
          offlineSession=false;
          session = nextSession;
          emit();
        });
        authSubscription=subscription?.data?.subscription||null;
      }
      const result = await client.auth.getSession();
      if (result.error) throw result.error;
      session = result.data && result.data.session || null;
      offlineSession=false;
      if (code && !session && !callbackExchangeAttempted) {
        callbackExchangeAttempted = true;
        const exchange = await client.auth.exchangeCodeForSession(code);
        if (exchange.error) throw exchange.error;
        session = exchange.data && exchange.data.session || null;
      }
      if (code && session) cleanCallbackUrl();
      emit();
      return getState();
    } catch (error) {
      if (global.console && typeof global.console.error === "function") global.console.error("[app-auth] authentication failed", JSON.stringify(safeError(error)));
      // Internet ruim (celular "online" sem rede de verdade, ou token vencido sem conseguir renovar):
      // se a sessão continua salva neste aparelho, segue com ela offline. Assim a biblioteca da conta
      // abre e as músicas aparecem; o login é confirmado sozinho quando a internet voltar.
      try { if (restoreOfflineSession()) { scheduleOfflineRetry(); return getState(); } } catch (_) { /* sem sessão salva: segue o erro normal */ }
      config = { ...config, error: "Não foi possível concluir o login. Tente novamente." };
      emit();
      return getState();
    }
  }

  let sdkDeferred = false;
  function deferSdkLoad(){
    const key=sessionStorageKey();let saved=null;
    try{saved=key&&JSON.parse(global.localStorage.getItem(key)||'null');}catch(_){saved=null;}
    if(!saved?.access_token||!saved.user?.id||!Number(saved.expires_at))return false;
    if(Number(saved.expires_at)*1000<Date.now()+5*60*1000)return false; // perto de vencer: renova agora
    if(!restoreOfflineSession())return false;
    const run=()=>initialize(false).catch(()=>{});
    if(typeof global.requestIdleCallback==='function')global.requestIdleCallback(run,{timeout:3500});else global.setTimeout(run,2500);
    return true;
  }
  let offlineRetryTimer = null;
  function scheduleOfflineRetry() {
    if (offlineRetryTimer || !global.setTimeout) return;
    offlineRetryTimer = global.setTimeout(() => {
      offlineRetryTimer = null;
      if (!offlineSession) return;
      if (global.navigator?.onLine === false || global.document?.visibilityState === "hidden") { scheduleOfflineRetry(); return; }
      initialize(true).catch(() => {});
    }, 45000);
  }

  function initialize(forceRefresh) {
    // O callback precisa ser capturado antes de qualquer await para evitar que
    // outra inicialização ou o carregamento do SDK altere o estado da URL.
    const initialCallbackCode = callbackCode();
    if (initializationPromise) return initializationPromise;
    initializationPromise = initializeOnce(Boolean(forceRefresh), initialCallbackCode)
      .finally(() => { initializationPromise = null; });
    return initializationPromise;
  }

  async function ensureLoginReady() {
    if (global.navigator?.onLine === false) throw new Error("Conecte-se à internet para entrar na sua conta.");
    // initialize() compartilha a preparação em andamento e permite uma nova tentativa
    // após falha. Nunca interpretar cliente ausente como configuração inexistente.
    if (!client) await initialize();
    if (!client) {
      if (config.error) throw new Error("Não foi possível preparar o login. Verifique sua conexão e tente novamente.");
      throw new Error("O login ainda não foi configurado pela equipe.");
    }
  }

  function signInWithGoogle() {
    if (googleSignInPromise) return googleSignInPromise;
    googleSignInPromise = (async () => {
      await ensureLoginReady();
      const redirectTo = `${new URL(global.location.href).origin}/`;
      const result = await client.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
      if (result.error) throw result.error;
    })().finally(() => { googleSignInPromise = null; });
    return googleSignInPromise;
  }

  // Login por e-mail com código de 6 dígitos (qualquer provedor: Outlook, Hotmail, Yahoo...).
  // Código em vez de link: o link mágico abre no navegador e não no app instalado (PWA/APK/iPhone).
  // O backend identifica a pessoa pelo id do Supabase, então nenhuma rota do servidor muda.
  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  function normalizeEmail(value) {
    const email = String(value || "").trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email) || email.length > 254) throw new Error("Digite um e-mail válido.");
    return email;
  }

  async function sendEmailCode(value) {
    await ensureLoginReady();
    const email = normalizeEmail(value);
    const result = await withTimeout(client.auth.signInWithOtp({ email, options: { shouldCreateUser: true } }), "O envio do código demorou demais. Tente novamente.", 15000);
    if (result.error) {
      if (Number(result.error.status) === 429) throw new Error("Muitos pedidos de código. Aguarde um minuto e tente de novo.");
      throw new Error("Não foi possível enviar o código para este e-mail.");
    }
    return { email };
  }

  async function verifyEmailCode(value, code) {
    await ensureLoginReady();
    const email = normalizeEmail(value);
    const token = String(code || "").replace(/\D/g, "");
    if (token.length < 6 || token.length > 10) throw new Error("Digite o código que chegou no seu e-mail.");
    const result = await withTimeout(client.auth.verifyOtp({ email, token, type: "email" }), "A confirmação do código demorou demais. Tente novamente.", 15000);
    if (result.error) throw new Error("Código inválido ou expirado. Peça um novo código.");
    session = result.data && result.data.session || session;
    offlineSession = false;
    emit();
    return getState();
  }

  // Excluir conta (Play Store/LGPD): o servidor apaga os dados e o login; aqui só encerra a sessão local.
  async function deleteAccount(confirmation) {
    if (!client && session) await initialize(false);
    if (!client || !session || !session.access_token) throw new Error("Entre na sua conta para excluí-la.");
    if (global.navigator && global.navigator.onLine === false) throw new Error("Conecte-se à internet para excluir a conta.");
    const response = await withTimeout(global.fetch(global.apiConfig.accountEndpoint(), {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
      body: JSON.stringify({ confirm: String(confirmation || "") })
    }), "A exclusão demorou demais. Verifique a internet e tente de novo.", 30000);
    let body = null;
    try { body = await response.json(); } catch (_error) { body = null; }
    if (!response.ok) throw new Error(body?.erro?.mensagem || "Não foi possível excluir a conta agora.");
    try { await client.auth.signOut({ scope: "local" }); } catch (_error) { /* o login pode já ter sido apagado */ }
    session = null;
    emit();
    return body || { deleted: true };
  }

  async function signInWithEmail(email, {shouldCreateUser = true} = {}) {
    await ensureLoginReady();
    const emailRedirectTo = new URL(global.location.href).origin + "/";
    const result = await client.auth.signInWithOtp({email,options:{emailRedirectTo,shouldCreateUser}});
    if (result.error) throw new Error("Não foi possível enviar o link de acesso. Confira o e-mail e tente novamente.");
  }

  async function signInWithPassword(email, password) {
    await ensureLoginReady();
    const result = await withTimeout(client.auth.signInWithPassword({ email: String(email || '').trim(), password }), "A conexão demorou. Tente novamente.");
    if (result.error || !result.data?.session?.user) throw new Error("Não foi possível entrar. Confira o e-mail e a senha e tente novamente.");
    session = result.data.session; offlineSession = false; emit();
    return getState();
  }

  async function signOut() {
    if(offlineSession){clearSavedSession();client?.auth?.stopAutoRefresh?.();authSubscription?.unsubscribe?.();authSubscription=null;client=null;session=null;offlineSession=false;emit();return;}
    if (!client) return;
    const result = await client.auth.signOut({ scope: "local" });
    if (result.error) throw result.error;
    session = null;
    emit();
  }

  async function updateProfile(values) {
    if (!client && session) await initialize(false);
    if (!client || !session || !session.user) throw new Error("Entre na sua conta para atualizar os dados na nuvem.");
    const profile = values && typeof values === "object" ? values : {};
    const ownerId=String(session.user.id),accessToken=session.access_token;
    const attributes = {
      data: {
        ...session.user.user_metadata,
        full_name: String(profile.name || "").trim(),
        phone: String(profile.phone || "").trim(),
        location: String(profile.location || '').trim().slice(0,120),
        instruments: Array.isArray(profile.instruments)?profile.instruments.filter(value=>typeof value==='string'&&value.length<=40).slice(0,20):[]
      }
    };
    const nextEmail = String(profile.email || "").trim();
    if (nextEmail && nextEmail !== session.user.email) attributes.email = nextEmail;
    const result = await client.auth.updateUser(attributes);
    if (result.error) throw result.error;
    if(String(session?.user?.id)!==ownerId)throw new Error('A conta mudou. Reabra o perfil para salvar.');
    if (result.data && result.data.user) session = { ...session, user: result.data.user };
    if(Object.prototype.hasOwnProperty.call(profile,'avatarUrl') && (profile.avatarUrl===null || String(profile.avatarUrl).startsWith('data:image/'))){
      const response=await withTimeout(global.fetch(global.apiConfig.collaborationEndpoint('/me/avatar'),{
        method:'PATCH',headers:{'Content-Type':'application/json',Authorization:'Bearer '+accessToken},
        body:JSON.stringify({avatarUrl:profile.avatarUrl})
      }), 'A foto foi salva neste aparelho, mas o envio para a conta demorou demais.');
      if(!response.ok)throw new Error('A foto foi salva neste aparelho, mas não foi possível guardá-la na conta.');
      const avatar=await response.json();
      if(String(session?.user?.id)!==ownerId)throw new Error('A conta mudou. Reabra o perfil para salvar.');
      profileAvatars.set(ownerId,avatar.avatarUrl??null);
    }
    emit();
    return getState();
  }

  function subscribe(listener) { listeners.add(listener); listener(getState()); return () => listeners.delete(listener); }
  function getAccessToken() { return session && session.access_token || null; }
  function createRealtimeChannel(topic, options) {
    if (!client || !session || !session.user) throw new Error("Entre na sua conta para ativar as atualizações em tempo real.");
    return client.channel(String(topic || ""), options || {});
  }

  function removeRealtimeChannel(channel) {
    if (!client || !channel) return Promise.resolve("ok");
    return client.removeChannel(channel);
  }
  function refreshConfiguration() { return initialize(true); }
  global.addEventListener?.('online',()=>{if(offlineSession)initialize(true).catch(()=>{});});

  global.appAuth = Object.freeze({ initialize, refreshConfiguration, signInWithGoogle, signInWithEmail, signInWithPassword, sendEmailCode, verifyEmailCode, deleteAccount, signOut, updateProfile, subscribe, getAccessToken, getState, createRealtimeChannel, removeRealtimeChannel });
})(window);
