(function (global) {
  "use strict";

  function bind(input, list, status) {
    let timer, request, activeIndex = -1;

    function cancelSearch() {
      clearTimeout(timer);
      timer = null;
      request?.abort();
      request = null;
    }

    function close() {
      cancelSearch();
      activeIndex = -1;
      list.replaceChildren();
      list.hidden = true;
      status.textContent = "";
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }

    function select(option) {
      input.value = option.textContent;
      close();
    }

    async function load(query) {
      const endpoint = global.apiConfig?.locationEndpoint("/search?q=" + encodeURIComponent(query));
      if (!endpoint) return;
      const current = new AbortController();
      request = current;
      const timeout = setTimeout(() => current.abort(), 8000);
      status.textContent = "Buscando endereços…";
      const isCurrent = () => request === current && input.isConnected;
      try {
        const response = await global.fetch(endpoint, {
          signal: current.signal,
          cache: "no-store",
          credentials: "omit",
          headers: { Accept: "application/json" }
        });
        if (!response.ok) throw new Error("location_search_failed");
        const body = await response.json();
        if (!isCurrent()) return;
        if (!Array.isArray(body?.results)) throw new Error("location_invalid_response");
        const addresses = body.results.flatMap(result => {
          const address = typeof result?.formattedAddress === "string" ? result.formattedAddress.trim() : "";
          return address && address.length <= input.maxLength ? [address] : [];
        });
        const unique = [...new Set(addresses)].slice(0, 5);
        for (const [index, address] of unique.entries()) {
          const option = input.ownerDocument.createElement("button");
          option.type = "button";
          option.tabIndex = -1;
          option.className = "location-option";
          option.id = list.id + "-" + index;
          option.setAttribute("role", "option");
          option.setAttribute("aria-selected", "false");
          option.textContent = address;
          // Mantenha o foco no campo até o toque selecionar o endereço.
          option.addEventListener("pointerdown", event => event.preventDefault());
          option.addEventListener("click", () => select(option));
          list.append(option);
        }
        list.hidden = unique.length === 0;
        input.setAttribute("aria-expanded", String(!list.hidden));
        status.textContent = unique.length ? "" : "Nenhum endereço encontrado. Você pode informar o local manualmente.";
      } catch (_) {
        if (isCurrent()) status.textContent = "Sugestões indisponíveis. Você pode informar o local manualmente.";
      } finally {
        clearTimeout(timeout);
        if (request === current) request = null;
      }
    }

    function onInput(event) {
      // Invalide o resultado anterior já na digitação, inclusive durante o debounce.
      close();
      const query = input.value.trim().replace(/\s+/g, " ");
      if (event.isComposing || query.length < 4 || query.length > 200) return;
      if (global.navigator.onLine === false) {
        status.textContent = "Sem conexão para buscar. Você pode informar o local manualmente.";
        return;
      }
      timer = setTimeout(() => { timer = null; if (input.isConnected) load(query); }, 400);
    }

    function onKeyDown(event) {
      if (event.isComposing) return;
      const options = list.children;
      if (event.key === "Escape" && (options.length || timer || request)) {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (options.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        options[activeIndex]?.setAttribute("aria-selected", "false");
        activeIndex = activeIndex < 0 && direction === -1 ? options.length - 1 : (activeIndex + direction + options.length) % options.length;
        const option = options[activeIndex];
        option.setAttribute("aria-selected", "true");
        input.setAttribute("aria-activedescendant", option.id);
        option.scrollIntoView({ block: "nearest" });
      } else if (event.key === "Enter" && activeIndex >= 0) {
        event.preventDefault();
        select(options[activeIndex]);
      }
    }

    input.addEventListener("input", onInput);
    input.addEventListener("compositionend", onInput);
    input.addEventListener("keydown", onKeyDown);
    input.addEventListener("blur", close);
    return () => {
      input.removeEventListener("input", onInput);
      input.removeEventListener("compositionend", onInput);
      input.removeEventListener("keydown", onKeyDown);
      input.removeEventListener("blur", close);
      close();
    };
  }

  global.eventLocationAutocomplete = Object.freeze({ bind });
})(window);
