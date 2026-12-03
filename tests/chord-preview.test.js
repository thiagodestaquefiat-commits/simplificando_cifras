const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

let clock = 0, contexts = 0;
const oscillators = [];
const window = { performance: { now: () => clock }, AudioContext: class {
  constructor() { contexts++; this.state = "suspended"; this.currentTime = 0; this.destination = {}; }
  async resume() { this.state = "running"; }
  createOscillator() {
    const node = { frequency: {}, connect() {}, disconnect() { this.disconnected = true; },
      start(time) { this.startTime = time; }, stop(time) { this.stopTime = time; } };
    oscillators.push(node); return node;
  }
  createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {} }; }
} };
const context = vm.createContext({ window, performance: window.performance, clearTimeout, setTimeout });
for (const file of ["js/chord-preview.js", "js/smart-scroll.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context);
const preview = window.chordPreview;
const guitar = { id: "guitar", tuning: [40, 45, 50, 55, 59, 64] };
const shape = { instrumentId: "guitar", renderer: "fretted", frets: [-1, 3, 2, 0, 1, 0] };
const keyboard = { id: "keyboard" };
const keys = { instrumentId: "keyboard", renderer: "keyboard", midiNotes: [48, 64, 67] };

(async () => {
  assert.equal(contexts, 0, "não há contexto de áudio antes do primeiro toque");
  assert.deepEqual(Array.from(preview.notesFor(shape, guitar)), [48, 52, 55, 60, 64]);
  assert.deepEqual(Array.from(preview.notesFor(shape, guitar, 2)), [50, 54, 57, 62, 66]);
  assert.deepEqual(Array.from(preview.notesFor(keys, keyboard, 2)), [48, 64, 67], "teclado sem capotraste");
  const states = [];
  const superseded = preview.play(shape, guitar, 0);
  assert.equal(await preview.play(shape, guitar, 2, active => states.push(active)), true);
  assert.equal(await superseded, null, "o primeiro toque pendente não monta uma segunda voz");
  assert.equal(contexts, 1);
  assert.equal(oscillators.length, 5);
  assert.equal(oscillators[0].frequency.value, 440 * 2 ** ((50 - 69) / 12));
  assert.ok(oscillators[1].startTime > oscillators[0].startTime, "rasgueado na ordem das cordas");
  assert.equal(preview.isSuppressing(), true);
  assert.equal(await preview.play(keys, keyboard, 0), true);
  assert.deepEqual(states, ["loading", "playing", "idle"]);
  assert.ok(oscillators.slice(0, 5).every(node => node.disconnected));
  assert.ok(oscillators.slice(5).every(node => node.startTime === oscillators[5].startTime));
  oscillators.at(-1).onended();
  assert.equal(preview.isSuppressing(), true, "mantém margem para áudio residual");
  clock = 201;
  assert.equal(preview.isSuppressing(), false);

  const bank = fs.readFileSync("assets/chord-preview-guitar-v1.wav");
  assert.equal(bank.readUInt32LE(24), 16000, "banco PCM mono a 16 kHz");
  assert.equal(bank.length, 44 + 16000 * .96 * 5 * 2);
  assert.ok(fs.readFileSync("service-worker.js", "utf8").includes("./assets/chord-preview-guitar-v1.wav"));
  let fetchCount = 0;
  window.fetch = async () => { fetchCount++; return { ok: true, arrayBuffer: async () => bank }; };
  window.AudioContext.prototype.decodeAudioData = async () => ({ duration: 4.8 });
  window.AudioContext.prototype.createBufferSource = function () {
    const node = this.createOscillator();
    node.playbackRate = {};
    node.start = function (time, offset, duration) { this.sampleStart = [time, offset, duration]; };
    return node;
  };
  const rerun = [];
  assert.equal(await preview.play(shape, guitar, 2, state => rerun.push(state)), true);
  const first = oscillators.at(-5);
  assert.equal(first.playbackRate.value, 2 ** ((50 - 52) / 12));
  assert.deepEqual(first.sampleStart.slice(1), [.96, .9]);
  preview.stop();
  assert.deepEqual(rerun, ["loading", "playing", "idle"]);
  assert.ok(first.disconnected);
  assert.equal(await preview.play(shape, guitar, 2), true);
  assert.deepEqual(oscillators.at(-5).sampleStart.slice(1), first.sampleStart.slice(1), "reinicia do começo do sample");
  assert.equal(fetchCount, 1);
  preview.stop();

  let sample, ignoring = false;
  const line = { dataset: { smartChords: "A D" }, querySelectorAll: () => [] };
  const container = { querySelectorAll: () => [line], addEventListener() {}, removeEventListener() {} };
  const controller = window.smartScroll.create({ stableMs: 120, ignoreAudio: () => ignoring, tuner: {
    async start(callback) { sample = callback; return true; }, stop() {}
  } });
  await controller.start(container);
  clock = 1000; sample(440);
  ignoring = true;
  clock = 1150; sample(440);
  clock = 1350; sample(440);
  assert.equal(controller.tracker.getIndex(), 0);
  ignoring = false;
  clock = 1400; sample(440);
  assert.equal(controller.tracker.getIndex(), 0, "não acumula o tempo de reprodução na confirmação");
  clock = 1520; sample(440);
  assert.equal(controller.tracker.getIndex(), 1);
  controller.stop();
  console.log("chord-preview: OK (casas, capotraste, teclado, troca, limpeza e rolagem inteligente)");
})().catch(error => { console.error(error); process.exitCode = 1; });
