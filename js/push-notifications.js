// MANUTENÇÃO: Notificações push do ROUDY (convites e mudanças nas escalas).
// MANUTENÇÃO: A permissão só é pedida quando a pessoa toca em "Ativar" (exigência do iPhone).
// MANUTENÇÃO: Não guarda nada no localStorage; o estado vem do próprio navegador (permissão + inscrição).
(function (global) {
  "use strict";

  const nav = global.navigator || {};
  let syncedFor = "";

  function supported() {
    return Boolean(nav.serviceWorker && global.PushManager && global.Notification);
  }
  function isIos() {
    return /iPad|iPhone|iPod/.test(nav.userAgent || "") || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  }
  function installed() {
    return Boolean(global.matchMedia && global.matchMedia("(display-mode: standalone)").matches) || nav.standalone === true;
  }
  function client() { return global.eventCollaboration; }
  function base64UrlToBytes(value) {
    const padded = (value + "=".repeat((4 - value.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/");
    const raw = global.atob(padded);
    return Uint8Array.from(raw, char => char.charCodeAt(0));
  }
  async function registration() {
    return nav.serviceWorker.ready;
  }
  async function currentSubscription() {
    if (!supported()) return null;
    try { return await (await registration()).pushManager.getSubscription(); } catch (_error) { return null; }
  }

  // "unsupported" | "install-first" (iPhone fora da tela inicial) | "denied" | "on" | "off"
  async function status() {
    if (!supported()) return isIos() && !installed() ? "install-first" : "unsupported";
    if (global.Notification.permission === "denied") return "denied";
    const subscription = await currentSubscription();
    return subscription && global.Notification.permission === "granted" ? "on" : "off";
  }

  async function enable() {
    if (!supported()) throw new Error(isIos() && !installed()
      ? "No iPhone, adicione o ROUDY à Tela de Início para receber notificações."
      : "Este navegador não recebe notificações.");
    const permission = await global.Notification.requestPermission();
    if (permission !== "granted") throw new Error("Permissão negada. Você pode liberar nas configurações do celular.");
    const reg = await registration();
    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      const { publicKey } = await client().pushPublicKey();
      subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) });
    }
    await client().savePushSubscription(subscription.toJSON());
    syncedFor = accountId();
    return "on";
  }

  async function disable() {
    const subscription = await currentSubscription();
    if (!subscription) return "off";
    try { await client().removePushSubscription(subscription.endpoint); } catch (_error) { /* o aparelho para de receber mesmo assim */ }
    await subscription.unsubscribe().catch(() => {});
    syncedFor = "";
    return "off";
  }

  function accountId() {
    return String(global.appAuth?.getState?.().user?.id || "");
  }

  // Ao entrar (ou trocar de conta), reassocia este aparelho à conta atual, sem pedir nada.
  async function syncAccount() {
    const account = accountId();
    if (!account || syncedFor === account || !supported() || global.Notification.permission !== "granted") return;
    const subscription = await currentSubscription();
    if (!subscription) return;
    try { await client().savePushSubscription(subscription.toJSON()); syncedFor = account; } catch (_error) { /* tenta na próxima */ }
  }

  // Ao sair da conta: este celular deixa de receber avisos da conta anterior.
  async function forgetDevice() {
    const subscription = await currentSubscription();
    if (!subscription) return;
    try { await client().removePushSubscription(subscription.endpoint); } catch (_error) { /* sem rede: o servidor limpa depois */ }
    syncedFor = "";
  }

  function clearBadge() {
    try { nav.clearAppBadge?.(); } catch (_error) { /* opcional */ }
    try { nav.serviceWorker?.controller?.postMessage({ type: "roudy-clear-badge" }); } catch (_error) { /* opcional */ }
  }

  // Abrir pelo toque na notificação: ./?escala=<id> ou ./#convites
  function openTarget(url) {
    let target;
    try { target = new URL(url, global.location.href); } catch (_error) { return; }
    const eventId = target.searchParams.get("escala");
    if (target.hash === "#convites") {
      let tries = 0;
      const tryInbox = () => {
        if (global.eventUserInvites?.openInbox && accountId()) { global.eventUserInvites.openInbox(); return; }
        if (++tries < 15) global.setTimeout(tryInbox, 700);
      };
      tryInbox();
    } else if (eventId) {
      let tries = 0;
      const tryOpen = () => {
        if (typeof global.findEvent === "function" && global.findEvent(eventId)) {
          try { global.switchTab?.("setlists"); } catch (_error) { /* segue */ }
          global.openSD(eventId);
          return;
        }
        if (++tries < 20) global.setTimeout(tryOpen, 700);
      };
      tryOpen();
    }
  }

  function consumeLaunchUrl() {
    const url = new URL(global.location.href);
    const hasEvent = url.searchParams.has("escala"), hasInbox = url.hash === "#convites";
    if (!hasEvent && !hasInbox) return;
    const launch = url.href;
    url.searchParams.delete("escala");
    if (hasInbox) url.hash = "";
    global.history.replaceState(global.history.state, "", url.pathname + url.search + url.hash);
    openTarget(launch);
  }

  if (nav.serviceWorker) {
    nav.serviceWorker.addEventListener("message", event => {
      if (event.data && event.data.type === "roudy-open") { clearBadge(); openTarget(event.data.url); }
    });
  }
  global.document?.addEventListener("visibilitychange", () => { if (global.document.visibilityState === "visible") clearBadge(); });

  global.roudyPush = Object.freeze({ supported, status, enable, disable, syncAccount, forgetDevice, clearBadge, consumeLaunchUrl, openTarget, isIos, installed });
})(typeof window !== "undefined" ? window : globalThis);
