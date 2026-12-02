// Lotes sequenciais, sem paginação visível. O chamador mantém a ordenação.
(function (global) {
  "use strict";
  const active = new WeakMap();
  const displayed = new WeakMap();

  function cancel(target) {
    const observer = active.get(target);
    observer?.disconnect();
    active.delete(target);
  }

  function render(target, length, append, options = {}) {
    const previous = displayed.get(target);
    cancel(target);
    target.replaceChildren();
    const size = options.batchSize || 32;
    // Num recálculo da mesma lista, manter o trecho já carregado evita que o navegador
    // limite a rolagem ao primeiro lote (por exemplo, após remover uma faixa lá embaixo).
    const initial = Math.max(size, options.retainCount || 0, options.key != null && previous?.key === options.key ? previous.cursor : 0);
    if (length <= initial || typeof global.IntersectionObserver !== "function") {
      append(0, length, null);
      displayed.set(target, { key: options.key, cursor: length });
      return;
    }
    const marker = global.document.createElement("span");
    marker.setAttribute("aria-hidden", "true");
    marker.style.cssText = "display:block;height:1px;pointer-events:none";
    target.append(marker);
    let cursor = 0;
    const next = count => {
      const end = Math.min(length, cursor + count);
      append(cursor, end, marker);
      cursor = end;
      displayed.set(target, { key: options.key, cursor });
    };
    next(initial);
    const observer = new global.IntersectionObserver(entries => {
      if (active.get(target) !== observer) return;
      if (!marker.isConnected) { cancel(target); return; }
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.unobserve(marker);
      next(size);
      if (cursor < length) observer.observe(marker);
      else { cancel(target); marker.remove(); }
    }, { root: options.root || null, rootMargin: "0px 0px 700px 0px" });
    active.set(target, observer);
    observer.observe(marker);
  }

  global.roudyProgressiveList = Object.freeze({ render, cancel });
})(window);
