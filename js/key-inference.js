// Estimativa do tom pelos acordes. Mesma regra de backend/app/services/key_inference.py:
// ao mudar uma, mude a outra (tests/key-inference.test.js confere os mesmos exemplos).
(function (global) {
  "use strict";
  const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  // Grafia mais usada em cifra (regra do ROUDY): C#, F#, Eb, Ab, Bb; menores C#m, F#m, G#m, Ebm, Bbm.
  const MAJOR = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  const MINOR = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];
  const FLATS = { Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#", Cb: "B", Fb: "E" };
  const DIATONIC = new Set(["0", "2m", "4m", "5", "7", "9m", "11m"]);
  const DISTINCT_WEIGHT = 3;

  function parse(chord) {
    const match = String(chord || "").match(/^([A-G][#b]?)(.*)$/);
    if (!match) return null;
    const root = NOTES.indexOf(FLATS[match[1]] || match[1]);
    if (root < 0) return null;
    const quality = match[2].split("/")[0];
    return { root, minor: quality.startsWith("m") && !quality.startsWith("maj") };
  }
  const parsedList = (chords) => (Array.isArray(chords) ? chords : []).map(parse).filter(Boolean);
  const same = (item, root, minor) => item.root === root && item.minor === minor;
  const inKey = (item, tonic) => DIATONIC.has(((item.root - tonic + 12) % 12) + (item.minor ? "m" : ""));
  function distinct(parsed) {
    const seen = new Map();
    parsed.forEach((item) => seen.set(item.root + (item.minor ? "m" : ""), item));
    return [...seen.values()];
  }

  function infer(chords) {
    const parsed = parsedList(chords);
    if (!parsed.length) return null;
    const unique = distinct(parsed), edges = [parsed[0], parsed[parsed.length - 1]];
    let best = 0, bestScore = -1;
    for (let tonic = 0; tonic < 12; tonic += 1) {
      let score = parsed.filter((item) => inKey(item, tonic)).length + DISTINCT_WEIGHT * unique.filter((item) => inKey(item, tonic)).length;
      edges.forEach((edge) => {
        if (same(edge, tonic, false)) score += 1.5;
        if (same(edge, (tonic + 9) % 12, true)) score += 1;
      });
      if (score > bestScore) { best = tonic; bestScore = score; }
    }
    const relative = (best + 9) % 12;
    return edges.every((edge) => same(edge, relative, true)) ? MINOR[relative] + "m" : MAJOR[best];
  }

  function fit(key, chords) {
    const tonic = parse(key), unique = distinct(parsedList(chords));
    if (!tonic || !unique.length) return null;
    const major = tonic.minor ? (tonic.root + 3) % 12 : tonic.root;
    return unique.filter((item) => inKey(item, major)).length / unique.length;
  }

  // Só contradiz o tom informado quando ele claramente não serve: a tônica nem aparece na música,
  // menos da metade dos acordes é do tom e existe outro tom que explica quase todos.
  function conflicts(key, chords) {
    const tonic = parse(key), parsed = parsedList(chords);
    if (!tonic || distinct(parsed).length < 3) return false;
    if (parsed.some((item) => item.root === tonic.root)) return false;
    return fit(key, chords) < 0.5 && fit(infer(chords), chords) >= 0.75;
  }

  function transpose(key, semitones) {
    const tonic = parse(key);
    if (!tonic) return key;
    const root = ((tonic.root + (Number(semitones) || 0)) % 12 + 12) % 12;
    return tonic.minor ? MINOR[root] + "m" : MAJOR[root];
  }

  global.keyInference = Object.freeze({ infer, fit, conflicts, transpose });
})(window);
