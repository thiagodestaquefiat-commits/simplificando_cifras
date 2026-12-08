const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Módulo do app: abrir pelo toque e controle de permissão.
const opened = [];
const replaced = [];
const context = {
  navigator: { userAgent: 'Android', serviceWorker: { addEventListener() {}, ready: Promise.resolve({}) } },
  PushManager: function () {}, Notification: { permission: 'default' },
  location: { href: 'https://roudy.app/?escala=ev-1&x=1' },
  history: { state: null, replaceState: (_s, _t, url) => replaced.push(url) },
  document: { addEventListener() {} },
  setTimeout: (fn) => fn(), URL, atob: (v) => Buffer.from(v, 'base64').toString('binary'),
  findEvent: (id) => id === 'ev-1', openSD: (id) => opened.push(id), switchTab() {},
};
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync('js/push-notifications.js', 'utf8'), context);
context.roudyPush.consumeLaunchUrl();
assert.deepEqual(opened, ['ev-1'], 'tocar na notificação abre a escala');
assert.equal(replaced[0], '/?x=1', 'o parâmetro sai da barra de endereço');

// Service worker: mostra a notificação e abre só endereços do próprio app.
const sw = fs.readFileSync('service-worker.js', 'utf8');
assert.match(sw, /addEventListener\("push"/);
assert.match(sw, /showNotification\(title/);
assert.match(sw, /data\.url\.startsWith\("\.\/"\)/, 'só abre links internos');
assert.match(sw, /addEventListener\("notificationclick"/);
assert.match(sw, /PUSH_BADGE_CACHE = "roudy-push-badge"/);
assert.ok(!'roudy-push-badge'.startsWith('simplificando-cifras-v'), 'o contador não é apagado na troca de versão');
assert.match(sw, /"\.\/js\/push-notifications\.js\?v=\d+"/);

// Interface: permissão só no toque do alternador; logout desassocia o aparelho.
const html = fs.readFileSync('index.html', 'utf8');
assert.match(html, /<script src="js\/push-notifications\.js\?v=\d+"><\/script>/);
assert.match(html, /onclick="openNotificationSettings\(\)"/);
assert.match(html, /onchange="toggleNotificationSetting\(this\)"/);
assert.doesNotMatch(html.slice(0, html.indexOf('function toggleNotificationSetting')), /requestPermission\(/, 'não pede permissão sozinho');
const logout = html.slice(html.indexOf('async function logoutAppAccount'), html.indexOf('async function logoutAppAccount') + 4000);
assert.ok(logout.indexOf('forgetDevice') > -1 && logout.indexOf('forgetDevice') < logout.indexOf('appAuth.signOut();}catch(error)'), 'sai da conta depois de desassociar o celular');
console.log('push-notifications ok');

// O caminho real das pessoas é o menu lateral (foto › Configurações e privacidade).
{
  const drawerList = html.slice(html.indexOf('function openAccountDrawerSettings'), html.indexOf('function openAccountDrawerSettings') + 6000);
  assert.match(drawerList, /onclick="openAccountDrawerNotificationSettings\(\)"/, 'Notificações aparece no menu lateral');
  assert.match(html, /function openAccountDrawerNotificationSettings\(\)/);
  console.log('push-notifications menu lateral ok');
}
