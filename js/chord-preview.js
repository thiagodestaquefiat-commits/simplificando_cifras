// Som de referência local: um banco pequeno de gravações e síntese de reserva.
(function (global) {
  "use strict";
  let context, current = null, requestId = 0, ignoreUntil = 0;
  let sampleBank;
  const SAMPLE_URL = "./assets/chord-preview-guitar-v1.wav";
  const SAMPLE_ROOTS = [40, 52, 64, 76, 83]; // E2, E3, E4, E5, B5: FreePats (CC0).
  const SLOT_SECONDS = 0.96, SAMPLE_SECONDS = 0.9;
  const now = () => global.performance.now();

  function notesFor(diagram, instrument, capo = 0) {
    if (!diagram || !instrument || diagram.instrumentId !== instrument.id) return [];
    if (diagram.renderer === "keyboard") {
      return (diagram.midiNotes || []).filter(note => Number.isInteger(note) && note >= 0 && note <= 127);
    }
    if (!Array.isArray(diagram.frets) || diagram.frets.length !== instrument.tuning.length) return [];
    const shift = Number.isInteger(capo) && capo >= 0 && capo <= 12 ? capo : 0;
    // Cada casa soma um semitom à corda solta; cordas abafadas não soam.
    // Na viola, o diagrama define a nota de referência de cada ordem.
    return diagram.frets.flatMap((fret, index) => {
      const note = instrument.tuning[index] + fret + shift;
      return Number.isInteger(fret) && fret >= 0 && Number.isInteger(note) && note >= 0 && note <= 127 ? [note] : [];
    });
  }

  function finish(group, interrupt) {
    if (current !== group) return;
    current = null;
    for (const { source, gain } of group.nodes) {
      source.onended = null;
      if (interrupt) { try { source.stop(); } catch (_) {} }
      source.disconnect();
      gain.disconnect();
    }
    // Margem para o buffer de captura e o som residual dos alto-falantes.
    if (group.started) ignoreUntil = now() + 200;
    try { if (group.session?.type === "playback") group.session.type = "auto"; } catch (_) {}
    group.onState("idle");
  }

  function stop() {
    requestId++;
    if (current) finish(current, true);
  }

  function within(promise, milliseconds, fallback) {
    let timer;
    return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), milliseconds); })])
      .finally(() => clearTimeout(timer));
  }

  function loadSamples(audio) {
    if (!global.fetch || !audio.decodeAudioData) return Promise.resolve(null);
    if (!sampleBank) {
      sampleBank = global.fetch(SAMPLE_URL)
        .then(response => { if (!response.ok) throw new Error("sample_unavailable"); return response.arrayBuffer(); })
        .then(bytes => audio.decodeAudioData(bytes))
        .then(buffer => {
          if (buffer.duration < SLOT_SECONDS * SAMPLE_ROOTS.length - .005) throw new Error("sample_incomplete");
          return buffer;
        })
        .catch(() => { sampleBank = null; return null; });
    }
    return sampleBank;
  }

  function sampleFor(note) {
    let index = 0;
    SAMPLE_ROOTS.forEach((root, i) => {
      if (Math.abs(note - root) < Math.abs(note - SAMPLE_ROOTS[index])) index = i;
    });
    return { offset: index * SLOT_SECONDS, rate: 2 ** ((note - SAMPLE_ROOTS[index]) / 12) };
  }

  async function play(diagram, instrument, capo, onState = () => {}, { allowPlaybackSession = true } = {}) {
    stop();
    const token = requestId, notes = notesFor(diagram, instrument, capo);
    const AudioContext = global.AudioContext || global.webkitAudioContext;
    if (!notes.length || !AudioContext) return false;
    const keyboard = diagram.renderer === "keyboard";
    const group = { nodes: [], onState, started: false, session: null };
    current = group;
    onState("loading");
    try {
      if (!context || context.state === "closed") {
        const audio = context = new AudioContext();
        audio.addEventListener?.("statechange", () => {
          if (context === audio && audio.state !== "running" && current?.started) stop();
        });
      }
      // Em sistemas que expõem Audio Session, pede saída de mídia só durante a prévia.
      // Não muda o modo quando a rolagem inteligente está usando o microfone.
      try {
        const session = global.navigator?.audioSession;
        if (allowPlaybackSession && session?.type === "auto") { session.type = "playback"; group.session = session; }
      } catch (_) {}
      // A liberação da saída acontece no gesto, antes de qualquer espera pelo arquivo.
      const resumed = context.state === "running" ? Promise.resolve(true) : context.resume().then(() => true);
      const [ready, buffer] = await Promise.all([within(resumed, 1600, false), within(loadSamples(context), 1050, null)]);
      if (token !== requestId) return null;
      if (!ready || context.state !== "running") throw new Error("audio_unavailable");
      group.started = true;
      const start = context.currentTime + 0.012;
      let latest = -Infinity, lastSource;
      notes.forEach((note, index) => {
        const time = start + index * (keyboard ? 0 : 0.021);
        const source = buffer ? context.createBufferSource() : context.createOscillator(), gain = context.createGain();
        group.nodes.push({ source, gain });
        const sample = buffer ? sampleFor(note) : null;
        const sustain = sample ? SAMPLE_SECONDS / sample.rate : 0.86;
        const end = time + Math.min(1.02, sustain);
        const volume = (sample ? 0.92 : 0.62) / notes.length;
        gain.gain.setValueAtTime(0.0001, time);
        gain.gain.exponentialRampToValueAtTime(volume, time + 0.009);
        if (sample) {
          source.buffer = buffer;
          source.playbackRate.value = sample.rate;
          gain.gain.setValueAtTime(volume, end - Math.min(.075, (end - time) / 3));
        } else {
          source.type = "triangle";
          source.frequency.value = 440 * 2 ** ((note - 69) / 12);
          gain.gain.exponentialRampToValueAtTime(volume * 0.3, time + 0.19);
        }
        gain.gain.exponentialRampToValueAtTime(0.0001, end - 0.001);
        source.connect(gain);
        gain.connect(context.destination);
        if (sample) source.start(time, sample.offset, SAMPLE_SECONDS);
        else source.start(time);
        source.stop(end);
        if (end >= latest) { latest = end; lastSource = source; }
      });
      lastSource.onended = () => finish(group, false);
      onState("playing");
      return true;
    } catch (_) {
      if (token !== requestId) return null;
      stop();
      return false;
    }
  }

  global.chordPreview = Object.freeze({ notesFor, play, stop, isSuppressing: () => Boolean(current?.started) || now() < ignoreUntil });
})(window);
