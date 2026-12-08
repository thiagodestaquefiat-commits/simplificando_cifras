// MANUTENÇÃO: Sugestões para encerrar o culto/evento a partir da última música do repertório.
// MANUTENÇÃO: Funciona só no aparelho, sobre a biblioteca do próprio usuário — sem IA, sem custo e sem banco novo.
// MANUTENÇÃO: O tema vem da letra (não do título); o tom é resolvido por transposição na hora de adicionar.
(function (global) {
  "use strict";

  const SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

  // Cada tema lista radicais (já sem acento). Uma palavra conta para o tema se começa com o radical.
  const THEMES = Object.freeze({
    cruz: ["cruz", "calvario", "sangue", "cordeiro", "cravo", "sacrifici", "madeiro", "crucific", "morreu", "ferida", "lado aberto"],
    graca: ["graca", "perdao", "perdo", "misericord", "redenc", "redim", "resgat", "pecad", "culpa", "salvac", "salvou", "lavou", "purific"],
    fidelidade: ["fiel", "fidelidade", "promess", "alianca", "cumpr", "nunca falh", "jamais falh", "nao falh"],
    entrega: ["entreg", "rendo", "render", "rendid", "quebrant", "altar", "submet", "oferta", "sou teu", "tudo que sou"],
    espirito: ["espirito", "fogo", "chama", "aviv", "uncao", "ungi", "derram", "chuva", "vento", "renov", "pentecost", "agua viva", "rio"],
    adoracao: ["ador", "exalt", "louv", "digno", "gloria", "majestade", "trono", "aleluia", "hosana", "santo", "magnific", "rei dos reis", "senhor dos senhores"],
    presenca: ["presenca", "intim", "abraco", "tua face", "contigo", "habit", "morar", "teu colo", "perto de ti", "teus bracos"],
    confianca: ["confi", "cuid", "pastor", "descans", "refugio", "abrigo", "rocha", "escudo", "socorr", "temer", "medo", "seguro", "fortaleza", "sustent"],
    vitoria: ["vitori", "venc", "batalha", "guerr", "milagr", "poder", "cura", "curar", "libert", "cadeia", "corrente", "gigante", "muralha", "impossivel", "inimigo"],
    consolo: ["esperanc", "consol", "lagrima", "chor", "deserto", "vale", "restaur", "aflic", "tempestade", "sofri", "dor", "cansad", "recomec"],
    amor: ["amor", "amou", "amado", "amar", "me ama", "te amo"],
    eternidade: ["volta", "voltar", "ceu", "eterni", "nuvens", "trombeta", "maranata", "jerusalem", "para sempre", "galardao"],
    missao: ["nacoes", "evangel", "missao", "colheita", "seara", "anunci", "proclam", "ide ", "povos"],
    gratidao: ["gratid", "obrigad", "agradec", "grato"],
    caminho: ["caminh", "direc", "guia", "conduz", "lampada", "tua palavra", "teus passos", "proposito", "chamado"]
  });

  const STOPWORDS = new Set(("a o e de da do das dos em no na nos nas um uma uns umas que se me te nos vos lhe eu tu ele ela nos vos eles elas " +
    "meu minha meus minhas teu tua teus tuas seu sua seus suas por para pra pro com sem sob sobre ate como mais menos muito pouco " +
    "ja nao sim so tao tambem quando onde quem qual quais porque pois mas ou nem isso isto aquilo esse essa este esta aquele aquela " +
    "ao aos as os la ai oh ah uh ou eh ho hey yeah vem vai sou es foi ser estar estou esta estao tem ter tenho ha hoje aqui " +
    "todo toda todos todas tudo nada cada outro outra coro refrao intro ponte final repete bis vez vezes deus senhor jesus").split(/\s+/));

  // Thiago, 08/12/2026: buscar "amor" trazia música secular (ex.: "Boate Azul"). Para encerrar o culto,
  // a letra precisa falar de Deus: termos fortes valem 2, termos comuns valem 1; precisa somar 2.
  // "Deus" sozinho vale 1: em música secular aparece como exclamação ("meu Deus").
  const SACRED_STRONG = ["senhor", "teu espirito", "jesus", "cristo", "aleluia", "hosana", "espirito santo", "cordeiro", "emanuel", "messias", "jave", "yahweh", "adonai", "altissimo", "salvador", "redentor", "calvario", "rei dos reis", "senhor dos senhores", "deus pai", "santo espirito"];
  const SACRED_WEAK = ["deus", "espirito", "teu poder", "teu fogo", "me rendo", "gloria", "santo", "louv", "cruz", "majestade", "trono", "oracao", "adorac", "exalt", "glorific", "magnific", "eterni", "pai celestial", "teu nome", "ressurre", "salvac", "redenc", "evangelho", "misericord", "fidelidade", "uncao", "aviv", "altar", "pecad", "principe da paz"];

  const CHORD_TOKEN = /^\(?[A-G](?:#|b)?(?:m|maj|min|dim|aug|sus|add|M)?[0-9]*(?:[#b+\-]?[0-9]+)*(?:\([^)]*\))?(?:\/[A-G](?:#|b)?)?\)?$/;
  const cache = new Map();

  function normalize(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLocaleLowerCase("pt-BR")
      .replace(/[^a-z0-9\s]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isChordLine(line) {
    const tokens = String(line || "").trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return false;
    const chords = tokens.filter((token) => CHORD_TOKEN.test(token.replace(/[|.,]/g, "")) || /^[|x0-9:]+$/i.test(token));
    return chords.length / tokens.length >= 0.6;
  }

  function lyricsOf(song) {
    if (!song || typeof song !== "object") return "";
    const parts = [];
    (Array.isArray(song.blocos) ? song.blocos : []).forEach((block) => { if (block && block.l) parts.push(String(block.l)); });
    const full = song.fullChordSheet;
    if (full && Array.isArray(full.sections) && full.sections.length) {
      full.sections.forEach((section) => (section && Array.isArray(section.linhas) ? section.linhas : []).forEach((line) => {
        if (line && line.letra) parts.push(String(line.letra));
      }));
    } else if (full && full.content) {
      String(full.content).split(/\r?\n/).forEach((line) => {
        if (line.trim() && !isChordLine(line) && !/^\s*\[.*\]\s*$/.test(line)) parts.push(line);
      });
    }
    return parts.join("\n");
  }

  function profile(song) {
    const cacheKey = song && song.id != null ? `${song.id}|${song.updatedAt || ""}` : null;
    if (cacheKey && cache.has(cacheKey)) return cache.get(cacheKey);
    const text = normalize(lyricsOf(song));
    const padded = ` ${text} `;
    const words = text ? text.split(" ") : [];
    const themes = {};
    Object.entries(THEMES).forEach(([theme, stems]) => {
      let hits = 0;
      stems.forEach((stem) => {
        if (stem.includes(" ")) {
          let from = 0;
          const needle = ` ${stem.trim()}`;
          while ((from = padded.indexOf(needle, from)) !== -1) { hits += 1; from += needle.length; }
        } else {
          words.forEach((word) => { if (word.startsWith(stem)) hits += 1; });
        }
      });
      if (hits) themes[theme] = hits;
    });
    const terms = {};
    words.forEach((word) => {
      if (word.length < 4 || STOPWORDS.has(word) || /^\d+$/.test(word)) return;
      const stem = word.length > 5 ? word.replace(/(s|es|mente)$/, "") : word;
      terms[stem] = (terms[stem] || 0) + 1;
    });
    let sacredScore = 0;
    const withTitle = ` ${normalize(song && song.title)} ${text} `, titledWords = withTitle.trim().split(" ");
    const hasTerm = (term) => term.includes(" ") ? withTitle.includes(` ${term}`) : titledWords.some((word) => word === term || (term.length >= 4 && word.startsWith(term)));
    SACRED_STRONG.forEach((term) => { if (hasTerm(term)) sacredScore += 2; });
    SACRED_WEAK.forEach((term) => { if (hasTerm(term)) sacredScore += 1; });
    const result = { hasLyrics: words.length >= 12, themes, terms, sacred: sacredScore >= 2 };
    if (cacheKey) {
      if (cache.size > 2000) cache.clear();
      cache.set(cacheKey, result);
    }
    return result;
  }

  function cosine(left, right) {
    let dot = 0, leftNorm = 0, rightNorm = 0;
    Object.entries(left).forEach(([key, value]) => { leftNorm += value * value; if (right[key]) dot += value * right[key]; });
    Object.values(right).forEach((value) => { rightNorm += value * value; });
    return dot && leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
  }

  function parseKey(value) {
    const match = String(value || "").trim().match(/^([A-G](?:#|b)?)(m(?!aj))?/);
    if (!match) return null;
    let index = SHARP.indexOf(match[1]);
    if (index < 0) index = FLAT.indexOf(match[1]);
    return index < 0 ? null : { index, minor: Boolean(match[2]) };
  }

  // Semitons para levar a música ao tom do alvo. Modos diferentes usam o relativo (Am ≈ C).
  function semitonesTo(fromKey, toKey) {
    const from = parseKey(fromKey), to = parseKey(toKey);
    if (!from || !to) return 0;
    const fromIndex = from.minor === to.minor ? from.index : from.index + (from.minor ? 3 : 0);
    const toIndex = from.minor === to.minor ? to.index : to.index + (to.minor ? 3 : 0);
    return ((toIndex - fromIndex) % 12 + 12) % 12;
  }

  function keyDistance(fromKey, toKey) {
    const shift = semitonesTo(fromKey, toKey);
    return Math.min(shift, 12 - shift);
  }

  function identity(song) {
    return normalize(song && song.title);
  }

  function suggest(options) {
    const settings = options || {};
    const reference = settings.reference;
    const targetKey = settings.targetKey || (reference && reference.key) || "";
    const limit = Math.max(1, Number(settings.limit) || 3);
    const excluded = new Set((settings.excludeIds || []).map(String));
    const excludedTitles = new Set((settings.excludeTitles || []).map(normalize).filter(Boolean));
    if (reference) excludedTitles.add(identity(reference));
    const base = profile(reference);
    if (!base.hasLyrics) return [];
    const seen = new Set();

    const scored = (Array.isArray(settings.candidates) ? settings.candidates : []).map((song) => {
      if (!song || excluded.has(String(song.id))) return null;
      const title = identity(song);
      if (!title || excludedTitles.has(title) || seen.has(title)) return null;
      seen.add(title);
      const candidate = profile(song);
      if (!candidate.hasLyrics || !candidate.sacred) return null;
      const themeScore = cosine(base.themes, candidate.themes);
      const lyricScore = cosine(base.terms, candidate.terms);
      if (themeScore < 0.35 && lyricScore < 0.12) return null;
      const distance = keyDistance(song.key, targetKey);
      const keyBonus = distance === 0 ? 0.1 : distance <= 2 ? 0.04 : 0;
      const sharedThemes = Object.keys(base.themes)
        .filter((theme) => candidate.themes[theme])
        .sort((a, b) => (base.themes[b] + candidate.themes[b]) - (base.themes[a] + candidate.themes[a]));
      return {
        song,
        score: themeScore * 0.65 + lyricScore * 0.35 + keyBonus,
        sharedThemes,
        semitones: semitonesTo(song.key, targetKey),
        keyDistance: distance
      };
    }).filter(Boolean);

    return scored
      .sort((a, b) => b.score - a.score || String(a.song.title || "").localeCompare(String(b.song.title || ""), "pt-BR"))
      .slice(0, limit);
  }

  // Encerramento pela pregação (Thiago, 06-07/12/2026): a equipe digita o versículo, a palavra-chave ou
  // a frase que o pastor pregou e o app procura de 3 a 5 louvores nas letras da biblioteca.
  // Funciona offline com as palavras digitadas; com internet, a IA só acrescenta palavras e temas
  // (ex.: "Isaías 9:6" -> maravilhoso, conselheiro, paz). Nunca inventa música: só o que já está na biblioteca.
  const BIBLE_BOOKS = new Set(("genesis gn exodo ex levitico lv numeros nm deuteronomio dt josue js juizes jz rute rt samuel sm reis rs cronicas cr " +
    "esdras ed neemias ne ester et jo salmo salmos sl proverbios pv eclesiastes ec cantares ct isaias is jeremias jr lamentacoes lm ezequiel ez " +
    "daniel dn oseias os joel jl amos am obadias ob jonas jn miqueias mq naum na habacuque hc sofonias sf ageu ag zacarias zc malaquias ml " +
    "mateus mt marcos mc lucas lc joao atos at romanos rm corintios co galatas gl efesios ef filipenses fp colossenses cl tessalonicenses ts " +
    "timoteo tm tito tt filemom fm hebreus hb tiago tg pedro pe judas jd apocalipse ap capitulo versiculo cap vers").split(/\s+/));

  function queryStems(text, isReference) {
    const result = [];
    normalize(text).split(" ").forEach((word) => {
      if (word.length < 3 || STOPWORDS.has(word) || /^\d+$/.test(word)) return;
      if (isReference && BIBLE_BOOKS.has(word)) return;
      const stem = word.length > 5 ? word.replace(/(mente|es|s)$/, "") : word;
      if (!result.includes(stem)) result.push(stem);
    });
    return result;
  }

  function looksLikeReference(text) {
    return /\d/.test(String(text || "")) && /(^|\s)[1-3]?\s*[a-zà-ú]{2,}\.?\s*\d{1,3}(?:\s*[:.,]\s*\d{1,3}(?:\s*[-–]\s*\d{1,3})?)?\s*$/i.test(String(text || "").trim());
  }

  function wordMatches(word, stem) {
    if (word === stem) return true;
    const root = stem.length >= 6 ? stem.slice(0, stem.length - 1) : stem;
    return root.length >= 4 && word.startsWith(root);
  }

  // Linhas da letra já normalizadas, guardadas por música: a busca não refaz o trabalho a cada pesquisa.
  const lineCache = new Map();
  function lyricLines(song) {
    const cacheKey = song && song.id != null ? `${song.id}|${song.updatedAt || ""}` : null;
    if (cacheKey && lineCache.has(cacheKey)) return lineCache.get(cacheKey);
    const lines = lyricsOf(song).split("\n").map((line) => line.trim()).filter(Boolean).map((line) => ({ line, words: normalize(line).split(" ") }));
    if (cacheKey) {
      if (lineCache.size > 2000) lineCache.clear();
      lineCache.set(cacheKey, lines);
    }
    return lines;
  }

  // Prepara as letras em pedaços pequenos, cedendo a vez para a tela entre eles: com bibliotecas grandes a
  // primeira busca não congela o celular (suíte de travamentos, 07/12/2026). Depois disso a busca é rápida.
  async function warm(songs, chunk) {
    const list = Array.isArray(songs) ? songs : [];
    const size = Math.max(5, Number(chunk) || 20);
    for (let index = 0; index < list.length; index += size) {
      list.slice(index, index + size).forEach((song) => { if (profile(song).hasLyrics) lyricLines(song); });
      if (index + size < list.length) await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  function searchByWord(options) {
    const settings = options || {};
    const query = String(settings.query || "").trim();
    const reference = looksLikeReference(query);
    const typed = queryStems(query, reference);
    const extra = queryStems((settings.words || []).join(" "), false).filter((stem) => !typed.includes(stem));
    if (!typed.length && !extra.length) return [];
    const queryThemes = {};
    const padded = ` ${normalize(query + " " + (settings.words || []).join(" "))} `;
    Object.entries(THEMES).forEach(([theme, stems]) => {
      stems.forEach((stem) => {
        if (stem.includes(" ") ? padded.includes(` ${stem.trim()}`) : padded.split(" ").some((word) => word.startsWith(stem))) queryThemes[theme] = (queryThemes[theme] || 0) + 1;
      });
    });
    (settings.themes || []).forEach((theme) => { if (THEMES[theme]) queryThemes[theme] = (queryThemes[theme] || 0) + 2; });
    const targetKey = settings.targetKey || "";
    const limit = Math.max(1, Math.min(5, Number(settings.limit) || 5));
    const excluded = new Set((settings.excludeIds || []).map(String));
    const excludedTitles = new Set((settings.excludeTitles || []).map(normalize).filter(Boolean));
    const seen = new Set();
    const weighted = [...typed.map((stem) => [stem, 2]), ...extra.map((stem) => [stem, 1])];

    const scored = (Array.isArray(settings.candidates) ? settings.candidates : []).map((song) => {
      if (!song || excluded.has(String(song.id))) return null;
      const title = identity(song);
      if (!title || excludedTitles.has(title) || seen.has(title)) return null;
      const candidate = profile(song);
      if (!candidate.hasLyrics || !candidate.sacred) return null;
      seen.add(title);
      const lines = lyricLines(song);
      let termScore = 0, bestLine = "", bestHits = 0;
      const found = new Set();
      lines.forEach(({ line, words }) => {
        let hits = 0;
        weighted.forEach(([stem, weight]) => {
          if (words.some((word) => wordMatches(word, stem))) { hits += weight; found.add(stem); }
        });
        if (hits > bestHits) { bestHits = hits; bestLine = line; }
      });
      weighted.forEach(([stem, weight]) => { if (found.has(stem)) termScore += weight; });
      // Thiago, 07/12/2026: "Algo novo" trazia "Boate Azul" só pela palavra "novo". Frase com 2+ palavras
      // precisa bater a maioria delas (ou várias palavras da IA) — uma palavra comum sozinha não basta.
      const typedFound = typed.filter((stem) => found.has(stem)).length, extraFound = extra.filter((stem) => found.has(stem)).length;
      const typedNeeded = typed.length <= 2 ? typed.length : Math.max(2, Math.ceil(typed.length * 0.4));
      const strongEnough = (typed.length && typedFound >= typedNeeded) || extraFound >= 2 || (typedFound + extraFound >= 2 && typed.length <= 1);
      const titleWords = title.split(" ");
      const titleScore = weighted.reduce((sum, [stem, weight]) => sum + (titleWords.some((word) => wordMatches(word, stem)) ? weight : 0), 0);
      const themeScore = cosine(queryThemes, candidate.themes);
      const score = termScore + titleScore + themeScore * 3;
      const titleHits = weighted.filter(([stem]) => titleWords.some((word) => wordMatches(word, stem))).length;
      if (!strongEnough && titleHits < Math.max(1, typedNeeded) && themeScore < 0.5) return null;
      const distance = targetKey ? keyDistance(song.key, targetKey) : 0;
      const sharedThemes = Object.keys(queryThemes).filter((theme) => candidate.themes[theme])
        .sort((a, b) => (candidate.themes[b] + queryThemes[b]) - (candidate.themes[a] + queryThemes[a]));
      return {
        song,
        score: score + (targetKey && distance === 0 ? 0.3 : 0),
        matchLine: bestLine.length > 90 ? bestLine.slice(0, 87).trimEnd() + "…" : bestLine,
        sharedThemes,
        semitones: targetKey ? semitonesTo(song.key, targetKey) : 0,
        keyDistance: distance
      };
    }).filter(Boolean);

    return scored
      .sort((a, b) => b.score - a.score || String(a.song.title || "").localeCompare(String(b.song.title || ""), "pt-BR"))
      .slice(0, limit);
  }

  const THEME_LABELS = Object.freeze({
    cruz: "Cruz", graca: "Graça", fidelidade: "Fidelidade", entrega: "Entrega", espirito: "Espírito Santo",
    adoracao: "Adoração", presenca: "Presença", confianca: "Confiança", vitoria: "Vitória", consolo: "Consolo",
    amor: "Amor de Deus", eternidade: "Eternidade", missao: "Missão", gratidao: "Gratidão", caminho: "Direção"
  });

  global.closingSuggestions = Object.freeze({
    suggest,
    searchByWord,
    warm,
    looksLikeReference,
    profile,
    lyricsOf,
    semitonesTo,
    keyDistance,
    themeLabel: (theme) => THEME_LABELS[theme] || theme
  });
})(typeof window !== "undefined" ? window : globalThis);
