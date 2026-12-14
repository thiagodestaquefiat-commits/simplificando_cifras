// SUÍTE DE TRAVAMENTOS (Thiago, 07/12/2026: "o ROUDY está travando muito").
// Abre o app num celular Android simulado (processador 4x mais lento, como um aparelho de entrada),
// com uma biblioteca grande (300 músicas com Letra e cifra) e 12 escalas, e mede cada caminho do culto:
// quanto tempo a tela fica travada (tarefas longas do navegador, acima de 50 ms).
//
// Roda com: node scripts/test-ui.js travamentos   (não gasta crédito da Netlify)
// Variáveis: ROUDY_CPU=4, ROUDY_SONGS=300, BROWSER_EXECUTABLE e ROUDY_PERF_REPORT (caminho do relatório).
// Resultado: tabela no terminal + tests/output/travamentos.json para comparar antes/depois.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const CPU = Number(process.env.ROUDY_CPU || 4);
const SONGS = Number(process.env.ROUDY_SONGS || 300);
// Orçamento por caminho: maior travada (ms) com o processador 4x mais lento.
// Acima disso a pessoa sente o app "congelar". Ajuste só para baixo.
const BUDGET = {
  'Abrir o app': 2500,
  'Biblioteca (300 músicas)': 1200,
  'Buscar na biblioteca': 600,
  'Abrir música': 900,
  'Trocar página da música': 600,
  'Rolagem automática (4 s)': 250,
  'Entrar e sair do Ao Vivo': 900,
  'Mudar o tom (salva sozinho)': 600,
  'Salvar biblioteca no aparelho': 900,
  'Fechar música': 600,
  'Aba Escalas': 900,
  'Abrir escala': 900,
  'Escala atualizando (5x)': 900,
  'Encerramento (busca)': 600,
};

const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const file = path.resolve(root, pathname === '/' ? 'index.html' : pathname.slice(1));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return response.writeHead(404).end();
  response.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' })[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(response);
});

// Biblioteca de teste: letra + cifra com ~48 linhas, como uma música real do Cifra Club.
function fixtureSongs(count) {
  const words = ['graça', 'fiel', 'cruz', 'amor', 'santo', 'glória', 'paz', 'vida', 'luz', 'rei', 'céu', 'fogo', 'rocha', 'mar', 'caminho', 'pai'];
  const chords = [['G', 'D', 'Em', 'C'], ['C', 'G', 'Am', 'F'], ['D', 'A', 'Bm', 'G'], ['E', 'B', 'C#m', 'A']];
  return Array.from({ length: count }, (_, i) => {
    const loop = chords[i % chords.length];
    const lines = [];
    ['Intro', 'Primeira Parte', 'Refrão', 'Segunda Parte', 'Refrão', 'Final'].forEach(section => {
      lines.push(`[${section}]`, '');
      for (let j = 0; j < 4; j++) lines.push(`${loop[j % 4]}          ${loop[(j + 1) % 4]}`, `Tua ${words[(i + j) % words.length]} me alcança e eu canto ${words[(i * 3 + j) % words.length]} linha ${j + 1}`);
      lines.push('');
    });
    return { id: `perf-${i}`, title: `Louvor de teste ${String(i + 1).padStart(3, '0')}`, artist: `Ministério ${i % 23}`, key: loop[0],
      blocos: [{ l: `Tua ${words[i % words.length]} me alcança`, c: loop.join(' ') }], fullChordSheet: { content: lines.join('\n') } };
  });
}

async function measure(page, name, action) {
  const started = await page.evaluate(() => performance.now());
  const wall = Date.now();
  await action();
  // Espera a tela assentar: dois quadros + folga para tarefas atrasadas (setTimeout/requestIdleCallback).
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 400)))));
  const tasks = await page.evaluate(start => window.__roudyLongTasks.filter(task => task.start >= start - 1), started);
  const longest = tasks.reduce((max, task) => Math.max(max, task.duration), 0);
  const blocking = tasks.reduce((sum, task) => sum + Math.max(0, task.duration - 50), 0);
  return { name, ms: Date.now() - wall, longest: Math.round(longest), blocking: Math.round(blocking), tasks: tasks.length };
}

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const executablePath = [process.env.BROWSER_EXECUTABLE, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find(value => value && fs.existsSync(value));
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const results = [];
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.__roudyLongTasks = [];
      try { new PerformanceObserver(list => list.getEntries().forEach(entry => window.__roudyLongTasks.push({ start: entry.startTime, duration: entry.duration }))).observe({ type: 'longtask', buffered: true }); } catch (_) { /* sem longtask: nada a medir */ }
    });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });

    results.push(await measure(page, 'Abrir o app', async () => {
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      await page.getByRole('button', { name: 'Continuar sem login' }).click({ timeout: 60000 });
      await page.waitForFunction(() => typeof openDetail === 'function' && Array.isArray(musicas) && musicas.length > 0, null, { timeout: 60000 });
    }));

    const songs = fixtureSongs(SONGS);
    await page.evaluate(songs => {
      musicas = songs.map(song => songModel.create(song));
      const ids = musicas.map(song => song.id);
      setlists = Array.from({ length: 12 }, (_, e) => eventModel.create({ id: `escala-${e}`, title: `Culto ${e + 1}`, date: `2026-12-${String(10 + e).padStart(2, '0')}`,
        leaderId: appCurrentUser.id, members: [{ ...appCurrentUser, isLeader: true }],
        repertoire: ids.slice(e * 8, e * 8 + 8).map((songId, i) => ({ id: `r${e}-${i}`, songId, shared: eventEditFromSong(eventSongCopy(musicas.find(song => song.id === songId))) })) }));
    }, songs);

    results.push(await measure(page, 'Biblioteca (300 músicas)', () => page.evaluate(() => { switchTab('setlists'); switchTab('musicas'); })));
    results.push(await measure(page, 'Buscar na biblioteca', async () => {
      await page.evaluate(() => openHomePlaylistSearch());
      await page.locator('#home-playlist-search-input').pressSequentially('louvor 12', { delay: 60 });
      await page.evaluate(() => closeHomePlaylistSearch());
    }));
    results.push(await measure(page, 'Abrir música', () => page.evaluate(() => openDetail('perf-7'))));
    results.push(await measure(page, 'Trocar página da música', () => page.evaluate(async () => {
      for (const index of [0, 1, 2, 0]) { setSongPage(index); await new Promise(resolve => setTimeout(resolve, 150)); }
    })));
    results.push(await measure(page, 'Rolagem automática (4 s)', async () => {
      await page.evaluate(() => { setSongPage(0); startAutoScroll(); });
      await page.waitForTimeout(4000);
      await page.evaluate(() => stopAutoScroll());
    }));
    results.push(await measure(page, 'Entrar e sair do Ao Vivo', () => page.evaluate(async () => {
      await enterStageMode(); await new Promise(resolve => setTimeout(resolve, 300)); await exitStageMode();
    })));
    results.push(await measure(page, 'Mudar o tom (salva sozinho)', () => page.evaluate(async () => {
      // Cada toque no tom salva a música; quatro toques seguidos, como no ensaio.
      for (let i = 0; i < 4; i++) { transpose(i % 2 ? -1 : 1); await new Promise(resolve => setTimeout(resolve, 120)); }
    })));
    results.push(await measure(page, 'Salvar biblioteca no aparelho', () => page.evaluate(() => songRepository.save(musicas))));
    results.push(await measure(page, 'Fechar música', () => page.evaluate(() => closeDetail())));
    results.push(await measure(page, 'Aba Escalas', () => page.evaluate(() => switchTab('setlists'))));
    results.push(await measure(page, 'Abrir escala', () => page.evaluate(() => openSD('escala-0'))));
    results.push(await measure(page, 'Escala atualizando (5x)', () => page.evaluate(async () => {
      // A escala aberta se redesenha quando chega mudança do líder (sincronização a cada poucos segundos).
      for (let i = 0; i < 5; i++) { openSD('escala-0', { preserveScroll: true, refreshChat: false }); await new Promise(resolve => setTimeout(resolve, 120)); }
    })));
    results.push(await measure(page, 'Encerramento (busca)', async () => {
      await page.locator('#event-closing-input').fill('graça fiel');
      await page.locator('#event-closing-input').press('Enter');
      await page.waitForSelector('.event-closing-suggestions .event-suggestion-row', { timeout: 15000 });
    }));

    const dom = await page.evaluate(() => ({ nodes: document.getElementsByTagName('*').length, heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null }));
    const report = { cpu: CPU, songs: SONGS, date: new Date().toISOString(), dom, results };
    const reportFile = process.env.ROUDY_PERF_REPORT || path.join(root, 'tests', 'output', 'travamentos.json');
    fs.mkdirSync(path.dirname(reportFile), { recursive: true });
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));

    console.log(`\nTravamentos — celular simulado (CPU ${CPU}x mais lenta), ${SONGS} músicas, 12 escalas`);
    console.log('Caminho'.padEnd(31) + 'Tempo'.padStart(8) + 'Maior travada'.padStart(15) + 'Bloqueio total'.padStart(16) + '  Orçamento');
    for (const row of results) {
      const budget = BUDGET[row.name], flag = budget && row.longest > budget ? '  ✗' : '  ✓';
      console.log(row.name.padEnd(31) + `${row.ms} ms`.padStart(8) + `${row.longest} ms`.padStart(15) + `${row.blocking} ms`.padStart(16) + `  ${budget || '—'} ms${flag}`);
    }
    console.log(`DOM: ${dom.nodes} elementos${dom.heapMb != null ? ` · memória JS: ${dom.heapMb} MB` : ''}`);

    assert.deepEqual(errors, [], 'nenhum erro de JavaScript durante o caminho');
    const over = results.filter(row => BUDGET[row.name] && row.longest > BUDGET[row.name]);
    assert.deepEqual(over.map(row => `${row.name}: ${row.longest} ms (máx. ${BUDGET[row.name]})`), [], 'caminhos acima do orçamento de travada');
    console.log('travamentos-ui.test.js: OK');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
