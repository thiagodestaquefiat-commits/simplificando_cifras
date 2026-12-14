(function (global) {
  "use strict";

  // A recuperação automática usa este filtro sem depender dos módulos de arquivo.
  const privateKeys = /^(?:__proto__|prototype|constructor|token|id_?token|access_?token|refresh_?token|authorization|password|secret|api_?key|service_?role_?key|client_?secret|session|auth|pkce|code_?verifier)$/i;
  function sanitize(value) {
    if (Array.isArray(value)) return value.map(sanitize);
    if (!value || typeof value !== "object") return value;
    const result = {};
    Object.entries(value).forEach(([key, item]) => {
      if (!privateKeys.test(key)) result[key] = sanitize(item);
    });
    return result;
  }

  const pending = new Map();
  function load(symbol, source) {
    if (global[symbol]) return Promise.resolve(global[symbol]);
    if (pending.has(symbol)) return pending.get(symbol);
    const work = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const failed = () => { script.remove(); reject(new Error("Não foi possível abrir a ferramenta de backup. Tente novamente.")); };
      script.src = source;
      script.onload = () => global[symbol] ? resolve(global[symbol]) : failed();
      script.onerror = failed;
      document.head.appendChild(script);
    }).finally(() => pending.delete(symbol));
    pending.set(symbol, work);
    return work;
  }

  global.libraryBackupData = Object.freeze({
    sanitize, maxBackupBytes: 25 * 1024 * 1024,
    loadExporter: () => load("libraryExporter", "js/export-library.js?v=5"),
    loadImporter: () => load("libraryImporter", "js/import-library.js?v=4")
  });
})(window);
