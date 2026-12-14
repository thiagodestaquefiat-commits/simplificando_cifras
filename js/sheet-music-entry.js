/* Metadata is available at once; the reader loads only for an actual score or file. */
(function (global) {
  "use strict";

  const accept = ".pdf,.musicxml,.xml,.mxl,application/pdf,application/vnd.recordare.musicxml+xml,application/vnd.recordare.musicxml";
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

  let pendingRender = null;
  async function loadReader() {
    if (!global.sheetMusicReader) await global.roudyLoadScript("js/sheet-music.js?v=3", "Não foi possível carregar o leitor de partitura. Tente novamente.");
    return global.sheetMusicReader;
  }

  async function render(container, sheet, options) {
    if (!container || !sheet) return;
    if (global.sheetMusicReader) return global.sheetMusicReader.render(container, sheet, options);
    const request = pendingRender = {};
    try {
      const reader = await loadReader();
      if (pendingRender !== request || !container.isConnected) return;
      return reader.render(container, sheet, options);
    } catch (error) {
      if (pendingRender !== request || !container.isConnected) return;
      const status = document.createElement("p");
      status.className = "sheet-music-status";
      status.textContent = error.message;
      container.replaceChildren(status);
      const page = container.closest(".song-page-sheet");
      if (page) delete page.dataset.scoreStarted;
      options?.onRendered?.();
    } finally {
      if (pendingRender === request) pendingRender = null;
    }
  }

  function releasePdf() {
    // Leaving the page also cancels a render queued while the script is loading.
    const wasPending = pendingRender !== null;
    pendingRender = null;
    const released = global.sheetMusicReader?.releasePdf();
    return wasPending || !!released;
  }

  global.sheetMusic = Object.freeze({
    normalize, accept, render, releasePdf,
    formatLabel: (sheet) => sheet?.format === "pdf" ? "PDF" : "MusicXML",
    importFile: async (file) => (await loadReader()).importFile(file),
    discard: async (sheet) => { if (normalize(sheet)?.format === "pdf") return (await loadReader()).discard(sheet); },
  });
})(window);
