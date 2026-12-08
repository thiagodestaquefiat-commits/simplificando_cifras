// MANUTENÇÃO: Partituras da música (PDF ou MusicXML), exibidas como página extra na tela da música.
// - MusicXML (.musicxml/.xml/.mxl) fica dentro da música (compactado), sincroniza com a biblioteca e
//   acompanha o Tom (transposição feita pelo OpenSheetMusicDisplay).
// - PDF fica guardado só neste aparelho (IndexedDB), porque a biblioteca vive no localStorage e um PDF
//   enche o espaço rápido. A música guarda só o nome/tamanho, para avisar nos outros aparelhos.
// - Bibliotecas externas são carregadas só quando a página Partitura é aberta.
(function (global) {
  "use strict";

  const OSMD_URL = "https://cdn.jsdelivr.net/npm/opensheetmusicdisplay@1.8.9/build/opensheetmusicdisplay.min.js";
  const PDFJS_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
  const PDFJS_WORKER_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  const JSZIP_URL = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
  const DB_NAME = "roudy-partituras";
  const STORE = "files";
  const MAX_PDF_BYTES = 15 * 1024 * 1024;
  const MAX_XML_STORED_CHARS = 450 * 1024; // a música inteira precisa caber no limite da sincronização
  const PDF_MAX_RENDERED_PAGES = 3;
  const PDF_MAX_PAGE_PIXELS = 3_000_000;
  const FORMATS = ["musicxml", "pdf"];

  function text(value) { return String(value == null ? "" : value).trim(); }

  function normalize(value) {
    if (!value || typeof value !== "object" || !FORMATS.includes(value.format)) return null;
    const base = { format: value.format, name: text(value.name).slice(0, 160) || "Partitura", size: Math.max(0, Number(value.size) || 0), addedAt: text(value.addedAt) || null };
    if (value.format === "musicxml") {
      const encoding = value.encoding === "gzip-base64" ? "gzip-base64" : "text";
      const data = typeof value.data === "string" ? value.data : "";
      return data ? { ...base, encoding, data } : null;
    }
    const fileKey = text(value.fileKey);
    return fileKey ? { ...base, fileKey } : null;
  }

  // ── Scripts externos (carregados uma vez, sob demanda) ──
  const loading = new Map();
  function loadScript(url, globalName) {
    if (global[globalName]) return Promise.resolve(global[globalName]);
    if (loading.has(url)) return loading.get(url);
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url; script.async = true;
      script.onload = () => global[globalName] ? resolve(global[globalName]) : reject(new Error("Biblioteca de partitura indisponível."));
      script.onerror = () => { loading.delete(url); reject(new Error("Não foi possível carregar o leitor de partitura. Verifique a internet e tente de novo.")); };
      document.head.appendChild(script);
    });
    loading.set(url, promise);
    return promise;
  }

  // ── Compactação do MusicXML (gzip nativo do navegador, com plano B em texto puro) ──
  function bytesToBase64(bytes) { let binary = ""; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(binary); }
  function base64ToBytes(value) { const binary = atob(value); const bytes = new Uint8Array(binary.length); for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i); return bytes; }
  async function compress(xml) {
    if (typeof global.CompressionStream !== "function") return { encoding: "text", data: xml };
    const stream = new Blob([xml]).stream().pipeThrough(new global.CompressionStream("gzip"));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    return { encoding: "gzip-base64", data: bytesToBase64(bytes) };
  }
  async function xmlOf(sheet) {
    if (sheet.encoding !== "gzip-base64") return sheet.data;
    if (typeof global.DecompressionStream !== "function") throw new Error("Este navegador não consegue abrir a partitura. Atualize o navegador.");
    const stream = new Blob([base64ToBytes(sheet.data)]).stream().pipeThrough(new global.DecompressionStream("gzip"));
    return new Response(stream).text();
  }

  // ── PDF guardado neste aparelho ──
  function openDb() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) { reject(new Error("Este navegador não permite guardar PDF no aparelho.")); return; }
      const request = global.indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Não foi possível abrir o armazenamento de partituras."));
    });
  }
  async function dbRun(mode, action) {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode), store = tx.objectStore(STORE), request = action(store);
        let result;
        request.onsuccess = () => { result = request.result; };
        tx.oncomplete = () => resolve(result);
        tx.onerror = tx.onabort = () => reject(tx.error || new Error("Não foi possível guardar a partitura neste aparelho."));
      });
    } finally { db.close(); }
  }
  const putFile = (key, blob) => dbRun("readwrite", (store) => store.put(blob, key));
  const getFile = (key) => dbRun("readonly", (store) => store.get(key));
  const deleteFile = (key) => dbRun("readwrite", (store) => store.delete(key));

  // ── Importação ──
  function kindOf(file) {
    const name = String(file && file.name || "").toLowerCase();
    if (name.endsWith(".pdf") || file.type === "application/pdf") return "pdf";
    if (name.endsWith(".mxl")) return "mxl";
    if (name.endsWith(".musicxml") || name.endsWith(".xml") || /musicxml|xml/.test(file.type || "")) return "musicxml";
    return null;
  }
  async function unzipMxl(file) {
    const JSZip = await loadScript(JSZIP_URL, "JSZip");
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    let path = null;
    const container = zip.file("META-INF/container.xml");
    if (container) {
      const doc = new DOMParser().parseFromString(await container.async("string"), "application/xml");
      path = doc.querySelector("rootfile")?.getAttribute("full-path") || null;
    }
    if (!path) path = Object.keys(zip.files).find((name) => !name.startsWith("META-INF/") && /\.(musicxml|xml)$/i.test(name)) || null;
    const entry = path && zip.file(path);
    if (!entry) throw new Error("O arquivo .mxl não tem uma partitura MusicXML dentro.");
    return entry.async("string");
  }
  function validateXml(xml) {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("O arquivo não é um MusicXML válido.");
    const root = doc.documentElement && doc.documentElement.nodeName;
    if (root !== "score-partwise" && root !== "score-timewise") throw new Error("O arquivo não é uma partitura MusicXML. No MuseScore, use Arquivo → Exportar → MusicXML.");
  }
  function newKey() { return "pt-" + (global.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2)); }

  async function importFile(file) {
    const kind = file && kindOf(file);
    if (!kind) throw new Error("Escolha um PDF ou um MusicXML (.musicxml, .xml ou .mxl).");
    const now = new Date().toISOString();
    if (kind === "pdf") {
      if (file.size > MAX_PDF_BYTES) throw new Error("O PDF passa de 15 MB. Envie um arquivo menor.");
      const fileKey = newKey();
      await putFile(fileKey, new Blob([await file.arrayBuffer()], { type: "application/pdf" }));
      return normalize({ format: "pdf", name: file.name, size: file.size, addedAt: now, fileKey });
    }
    const xml = kind === "mxl" ? await unzipMxl(file) : await file.text();
    validateXml(xml);
    const packed = await compress(xml);
    if (packed.data.length > MAX_XML_STORED_CHARS) throw new Error("Esta partitura é grande demais para sincronizar. Tente exportar só a parte da melodia ou do seu instrumento.");
    return normalize({ format: "musicxml", name: file.name, size: file.size, addedAt: now, ...packed });
  }

  async function discard(sheet) {
    const value = normalize(sheet);
    if (value && value.format === "pdf") { try { await deleteFile(value.fileKey); } catch (_) {} }
  }

  // ── Exibição ──
  // Guarda o último desenho para não redesenhar a cada atualização da tela (mesma partitura, tom e tamanho).
  let cache = { key: null, node: null };
  function cacheKey(sheet, options, width) { return [sheet.format, sheet.fileKey || sheet.data.length + ":" + sheet.data.slice(0, 64), options.semitones || 0, options.zoom || 1, Math.round(width / 40)].join("|"); }

  function message(container, html) { container.innerHTML = `<p class="sheet-music-status">${html}</p>`; }

  async function renderMusicXml(target, sheet, options) {
    const lib = await loadScript(OSMD_URL, "opensheetmusicdisplay");
    const xml = await xmlOf(sheet);
    const osmd = new lib.OpenSheetMusicDisplay(target, { autoResize: false, backend: "svg", drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false, drawCredits: false, drawPartNames: false });
    await osmd.load(xml);
    const semitones = Number(options.semitones) || 0;
    if (semitones && lib.TransposeCalculator) {
      osmd.TransposeCalculator = new lib.TransposeCalculator();
      osmd.Sheet.Transpose = ((semitones + 6) % 12 + 12) % 12 - 6; // sobe ou desce pelo caminho mais curto
      osmd.updateGraphic();
    }
    osmd.zoom = options.zoom || 1;
    osmd.render();
  }

  // PDF: mantém o documento aberto só enquanto está em uso. Um desenho por vez,
  // sem guardar todos os canvases e sem reler o arquivo ao ajustar tom ou zoom.
  let activePdf = null;
  const pdfActive = (session) => activePdf === session;
  function pdfOpening() {
    const status = document.createElement("div");
    status.className = "sheet-music-status sheet-music-opening";
    status.setAttribute("role", "status");
    status.innerHTML = '<span>Abrindo partitura…</span><progress aria-label="Abrindo partitura"></progress>';
    return status;
  }
  function cancelPdfJob(job) {
    if (!job || job.cancelled) return;
    job.cancelled = true;
    job.task?.cancel();
  }
  function clearPdfCanvas(slot) {
    if (!slot.canvas) return;
    slot.canvas.width = slot.canvas.height = 0;
    slot.canvas.remove();
    slot.canvas = null;
    slot.status.hidden = false;
  }
  function releasePdf() {
    const session = activePdf;
    if (!session) return false;
    activePdf = null;
    session.observer?.disconnect();
    session.scrollTarget?.removeEventListener("scroll", session.onScroll);
    if (session.frame != null) global.cancelAnimationFrame(session.frame);
    cancelPdfJob(session.job);
    for (const slot of session.drawn) clearPdfCanvas(slot);
    session.drawn.clear();
    session.target.remove();
    if (session.loadingTask) Promise.resolve(session.loadingTask.destroy()).catch(() => {});
    return true;
  }

  function sizePdfSlot(slot, width) {
    slot.node.style.width = `${Math.ceil(width)}px`;
    slot.node.style.setProperty("--sheet-page-height", `${Math.ceil(width * slot.aspect)}px`);
  }
  function pdfSlot(index, total, aspect, width) {
    const node = document.createElement("div");
    node.className = "sheet-music-page-slot";
    node.dataset.pdfPage = String(index);
    const label = document.createElement("span");
    label.className = "sheet-music-page-label";
    label.textContent = `Página ${index} de ${total}`;
    const body = document.createElement("div");
    body.className = "sheet-music-page-body";
    const status = document.createElement("p");
    status.className = "sheet-music-status";
    status.textContent = `Carregando página ${index}…`;
    body.append(status);
    node.append(label, body);
    const slot = { index, node, body, status, aspect, canvas: null, failed: false };
    sizePdfSlot(slot, width);
    return slot;
  }

  async function drawPdfPage(session, slot, firstPage) {
    const job = { slot, task: null, cancelled: false };
    session.job = job;
    let page, canvas;
    try {
      page = firstPage || await session.document.getPage(slot.index);
      if (!pdfActive(session) || job.cancelled) return;
      const base = page.getViewport({ scale: 1 }), width = session.width;
      const aspect = base.height / base.width;
      const pixelRatio = Math.min(2, global.devicePixelRatio || 1, Math.sqrt(PDF_MAX_PAGE_PIXELS / (width * width * aspect)));
      const viewport = page.getViewport({ scale: width / base.width * pixelRatio });
      canvas = document.createElement("canvas");
      canvas.className = "sheet-music-pdf-page";
      canvas.width = Math.max(1, Math.floor(viewport.width)); canvas.height = Math.max(1, Math.floor(viewport.height));
      canvas.style.width = "100%";
      canvas.setAttribute("aria-label", `Partitura, página ${slot.index}`);
      job.task = page.render({ canvasContext: canvas.getContext("2d"), viewport });
      await job.task.promise;
      if (!pdfActive(session) || job.cancelled) return;
      slot.aspect = aspect;
      sizePdfSlot(slot, width);
      slot.status.hidden = true;
      slot.body.append(canvas);
      slot.canvas = canvas;
      session.drawn.add(slot);
      if (session.opening) {
        session.opening.remove(); session.opening = null;
        session.pages.hidden = false;
        observePdfPages(session);
      }
      session.onRendered?.();
    } catch (error) {
      if (!pdfActive(session) || job.cancelled) return;
      slot.failed = true;
      slot.status.textContent = `Não foi possível exibir a página ${slot.index}.`;
      if (session.opening) {
        session.opening.remove(); session.opening = null;
        session.pages.hidden = false;
        observePdfPages(session);
        session.onRendered?.();
      }
    } finally {
      if (canvas && slot.canvas !== canvas) canvas.width = canvas.height = 0;
      page?.cleanup?.();
      session.job = null;
      if (pdfActive(session)) schedulePdfPages(session);
    }
  }

  function schedulePdfPages(session) {
    if (!session.pages || session.frame != null || !pdfActive(session)) return;
    session.frame = global.requestAnimationFrame(() => {
      session.frame = null;
      if (!pdfActive(session) || !session.target.isConnected) return;
      if (session.opening) {
        if (!session.job) drawPdfPage(session, session.slots[0], session.firstPage);
        return;
      }
      const bounds = session.scrollRoot?.getBoundingClientRect() || { top: 0, bottom: global.innerHeight };
      if (session.observer && !session.nearby.size) return;
      const nearby = session.observer ? [...session.nearby] : session.slots;
      const wanted = nearby.map(slot => {
        const rect = slot.node.getBoundingClientRect();
        const distance = Math.max(bounds.top - rect.bottom, rect.top - bounds.bottom, 0);
        return { slot, distance, center: Math.abs((rect.top + rect.bottom - bounds.top - bounds.bottom) / 2) };
      }).filter(entry => entry.distance <= 160)
        .sort((a, b) => a.distance - b.distance || a.center - b.center)
        .slice(0, PDF_MAX_RENDERED_PAGES).map(entry => entry.slot);
      for (const slot of session.drawn) if (!wanted.includes(slot)) { clearPdfCanvas(slot); session.drawn.delete(slot); }
      if (session.job) {
        if (!wanted.includes(session.job.slot)) cancelPdfJob(session.job);
        return;
      }
      const next = wanted.find(slot => !slot.canvas && !slot.failed);
      if (next) drawPdfPage(session, next);
    });
  }

  function observePdfPages(session) {
    session.scrollRoot = session.target.closest("#view-detail");
    if (global.IntersectionObserver) {
      session.observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const slot = session.slots[Number(entry.target.dataset.pdfPage) - 1];
          if (entry.isIntersecting) session.nearby.add(slot); else session.nearby.delete(slot);
        }
        schedulePdfPages(session);
      }, { root: session.scrollRoot, rootMargin: "160px 0px" });
      for (const slot of session.slots) session.observer.observe(slot.node);
    }
    session.onScroll = () => schedulePdfPages(session);
    session.scrollTarget = session.scrollRoot || global;
    session.scrollTarget.addEventListener("scroll", session.onScroll, { passive: true });
  }

  async function openPdf(session, sheet) {
    try {
      const blob = await getFile(sheet.fileKey).catch(() => null);
      if (!pdfActive(session)) return;
      if (!blob) {
        message(session.target, `O PDF <strong>${escapeHtml(sheet.name)}</strong> foi enviado em outro aparelho e fica guardado só nele. Envie o arquivo de novo aqui para ver neste aparelho.`);
        session.onRendered?.();
        return;
      }
      const pdfjs = await loadScript(PDFJS_URL, "pdfjsLib");
      if (!pdfActive(session)) return;
      const data = new Uint8Array(await blob.arrayBuffer());
      if (!pdfActive(session)) return;
      pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      session.loadingTask = pdfjs.getDocument({ data, isEvalSupported: false });
      session.document = await session.loadingTask.promise;
      if (!pdfActive(session)) return;
      const firstPage = await session.document.getPage(1);
      if (!pdfActive(session)) return;
      const viewport = firstPage.getViewport({ scale: 1 });
      session.pages = document.createElement("div");
      session.pages.hidden = true;
      const fragment = document.createDocumentFragment();
      for (let i = 1; i <= session.document.numPages; i++) {
        const slot = pdfSlot(i, session.document.numPages, viewport.height / viewport.width, session.width);
        session.slots.push(slot);
        fragment.append(slot.node);
      }
      session.pages.append(fragment);
      session.target.append(session.pages);
      session.firstPage = firstPage;
      await drawPdfPage(session, session.slots[0], firstPage);
      session.firstPage = null;
    } catch (error) {
      if (!pdfActive(session)) return;
      message(session.target, escapeHtml(error?.message || "Não foi possível abrir a partitura."));
      session.onRendered?.();
    }
  }

  function renderPdf(container, sheet, options) {
    const width = Math.max(280, container.clientWidth || 340) * (options.zoom || 1);
    if (activePdf?.fileKey === sheet.fileKey) {
      const session = activePdf;
      session.onRendered = options.onRendered;
      if (session.target.parentElement !== container) container.replaceChildren(session.target);
      if (Math.abs(session.width - width) >= 1) {
        session.width = width;
        cancelPdfJob(session.job);
        for (const slot of session.slots) { clearPdfCanvas(slot); sizePdfSlot(slot, width); slot.failed = false; }
        session.drawn.clear();
        schedulePdfPages(session);
      }
      session.onRendered?.();
      return session.ready;
    }
    releasePdf();
    const target = document.createElement("div"), opening = pdfOpening();
    target.className = "sheet-music-canvas";
    target.append(opening);
    container.replaceChildren(target);
    const session = { fileKey: sheet.fileKey, target, opening, width, onRendered: options.onRendered,
      slots: [], nearby: new Set(), drawn: new Set(), frame: null, job: null };
    activePdf = session;
    session.ready = openPdf(session, sheet);
    return session.ready;
  }

  function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char])); }

  async function render(container, sheetValue, options = {}) {
    const sheet = normalize(sheetValue);
    if (!container || !sheet) return;
    if (sheet.format === "pdf") return renderPdf(container, sheet, options);
    releasePdf();
    const width = container.clientWidth || 340, key = cacheKey(sheet, options, width);
    if (cache.key === key && cache.node) { container.replaceChildren(cache.node); options.onRendered?.(); return; }
    const target = document.createElement("div");
    target.className = "sheet-music-canvas";
    message(container, "Abrindo a partitura…");
    try {
      // O OSMD mede o contêiner ao desenhar, então ele precisa estar na página.
      container.replaceChildren(target);
      await renderMusicXml(target, sheet, options);
      cache = { key, node: target };
    } catch (error) {
      if (container.isConnected) message(container, escapeHtml(error && error.message || "Não foi possível abrir a partitura."));
    }
    options.onRendered?.();
  }

  global.sheetMusic = Object.freeze({ normalize, importFile, discard, render, releasePdf, formatLabel: (sheet) => sheet && sheet.format === "pdf" ? "PDF" : "MusicXML", accept: ".pdf,.musicxml,.xml,.mxl,application/pdf,application/vnd.recordare.musicxml+xml,application/vnd.recordare.musicxml" });
})(window);
