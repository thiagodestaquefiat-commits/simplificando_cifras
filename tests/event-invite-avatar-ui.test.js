const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 720 } });
    await page.setContent('<div class="event-add-member"></div>');
    const jpeg = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      return canvas.toDataURL('image/jpeg');
    });
    await page.route('https://avatars.example.invalid/**', route => route.request().url().endsWith('/ok.jpg')
      ? route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpeg.split(',')[1], 'base64') })
      : route.abort());
    await page.evaluate(jpeg => {
      const people = [
        { id: 'custom', name: 'Ana', avatarUrl: jpeg },
        { id: 'google', name: 'Bruno', avatarUrl: 'https://avatars.example.invalid/ok.jpg' },
        { id: 'removed', name: 'Clara', avatarUrl: null },
        { id: 'broken', name: 'Davi', avatarUrl: 'https://avatars.example.invalid/broken.jpg' },
        { id: 'invalid', name: 'Eva', avatarUrl: 'data:text/html,ignored' }
      ];
      window.appAuth = { getState: () => ({ authenticated: true, user: { id: 'leader' } }) };
      window.eventInviteRoles = () => ['Vocal', 'Baixo'];
      window.eventCollaboration = {
        searchUsers: async (_query, _offset, role) => {
          window.searchedRole = role;
          return { users: people };
        },
        inviteUser: async (...args) => { window.sentInvite = args; }
      };
    }, jpeg);
    await page.addScriptTag({ path: path.join(__dirname, '../js/event-user-invites.js') });

    async function checkImages(query, photos) {
      await page.locator(query).fill('nome');
      await page.waitForFunction(selector => {
        const rows = Array.from(document.querySelectorAll(selector));
        return rows.length === 5 && rows.slice(0, 2).every(row => row.querySelector('img')?.naturalWidth > 0)
          && rows[3].textContent === 'D';
      }, photos);
      const images = page.locator(photos);
      assert.equal(await images.nth(0).locator('img').getAttribute('src'), jpeg);
      assert.equal(await images.nth(1).locator('img').getAttribute('src'), 'https://avatars.example.invalid/ok.jpg');
      assert.deepEqual(await images.allTextContents(), ['', '', 'C', 'D', 'E']);
    }

    await page.evaluate(() => eventUserInvites.openSearchSheet('evento', { role: 'Vocal' }));
    await page.waitForSelector('#event-people-search-layer.is-open');
    await checkImages('#event-people-search-input', '.event-people-search-avatar');
    assert.equal(await page.evaluate(() => window.searchedRole), 'Vocal');
    await page.getByRole('combobox', { name: 'Convidar como' }).selectOption('Baixo');
    await page.waitForFunction(() => window.searchedRole === 'Baixo');
    await page.getByRole('button', { name: 'Convidar Ana' }).click();
    await page.waitForFunction(() => !!window.sentInvite);
    assert.deepEqual(await page.evaluate(() => window.sentInvite), ['evento', 'custom', 'Baixo']);

    await page.evaluate(() => { eventUserInvites.closeSearchSheet(); eventUserInvites.openEditor(); });
    await checkImages('#event-user-search', '.user-invite-avatar');
    console.log('event-invite-avatar-ui: OK (foto salva, Google, remoção, falha e envio do convite)');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
