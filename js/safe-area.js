// Tela por baixo das barras do Android (20/12/2026 — Galaxy A14 e S21 Ultra).
// Em alguns aparelhos o app instalado é desenhado na tela inteira, por baixo da barra de status e dos
// botões do Android, mas o aparelho informa margem de segurança zero (env(safe-area-inset-*) = 0).
// Resultado: topo cortado e a barra Home/Buscar escondida atrás dos botões.
// Aqui a gente reconhece exatamente esse caso e preenche --roudy-safe-*; em todos os outros (navegador,
// iPhone, app que já respeita as barras, tela cheia de verdade) nada muda e vale o env() do aparelho.
(function safeArea(global) {
  "use strict";
  const TOP = 30, BOTTOM = 48, TOLERANCE = 2;
  const SIDES = ["top", "right", "bottom", "left"];

  // Conta pura (testada em tests/safe-area.test.js): devolve as margens ou null quando não precisa.
  function compute({ android, fullscreen, innerHeight, innerWidth, screenHeight, screenWidth, insets, typing, active, angle }) {
    if (!android || fullscreen || insets.some((value) => value > 0)) return null;
    const landscape = innerWidth > innerHeight;
    const long = Math.max(screenHeight, screenWidth), short = Math.min(screenHeight, screenWidth);
    if (!long || !short) return null;
    const full = innerHeight >= (landscape ? short : long) - TOLERANCE;
    // O teclado aberto encolhe a janela: enquanto a pessoa digita, mantém o que já estava valendo.
    if (!full && !(active && typing)) return null;
    if (!landscape || typing && !full) return { top: TOP, right: 0, bottom: BOTTOM, left: 0 };
    // Deitado, os botões do celular ficam na lateral (tablet continua embaixo).
    if (short >= 600) return { top: TOP, right: 0, bottom: BOTTOM, left: 0 };
    return angle === 270 ? { top: TOP, right: 0, bottom: 0, left: BOTTOM } : { top: TOP, right: BOTTOM, bottom: 0, left: 0 };
  }
  if (typeof module !== "undefined" && module.exports) { module.exports = { compute }; return; }
  if (!/Android/i.test(navigator.userAgent)) return;

  const root = document.documentElement;
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;box-sizing:content-box;width:0;height:0;" +
    SIDES.map((side) => `padding-${side}:env(safe-area-inset-${side},0px)`).join(";");
  root.appendChild(probe);

  function update() {
    const style = getComputedStyle(probe), focused = document.activeElement;
    const next = compute({
      android: true,
      fullscreen: Boolean(document.fullscreenElement) || matchMedia("(display-mode: fullscreen)").matches,
      innerHeight: global.innerHeight, innerWidth: global.innerWidth,
      screenHeight: screen.height, screenWidth: screen.width,
      insets: SIDES.map((side) => parseFloat(style.getPropertyValue(`padding-${side}`)) || 0),
      typing: Boolean(focused && (focused.isContentEditable || /^(INPUT|TEXTAREA)$/.test(focused.tagName))),
      active: root.classList.contains("under-system-bars"),
      angle: screen.orientation?.angle ?? 0
    });
    root.classList.toggle("under-system-bars", Boolean(next));
    for (const side of SIDES) {
      if (next) root.style.setProperty(`--roudy-safe-${side}`, `${next[side]}px`);
      else root.style.removeProperty(`--roudy-safe-${side}`);
    }
  }
  update();
  global.addEventListener("resize", update, { passive: true });
  global.addEventListener("orientationchange", update, { passive: true });
  global.addEventListener("pageshow", update, { passive: true });
  document.addEventListener("fullscreenchange", update);
  // Se o aparelho passar a informar a margem de verdade depois de abrir, ela assume.
  if (typeof ResizeObserver === "function") new ResizeObserver(update).observe(probe, { box: "border-box" });
})(typeof window !== "undefined" ? window : globalThis);
