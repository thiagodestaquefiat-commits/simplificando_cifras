const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const html = fs.readFileSync("index.html", "utf8");

let parsed = 0, summaries = 0;
const ctx = vm.createContext({
  songFormat: {
    chordLine: line => /^[A-G]/.test(line),
    harmonicSummary: song => { summaries++; return song.summary; }
  },
  multiInstrumentChordLibrary: { parseChord: token => { parsed++; return /^[A-G]/.test(token); } }
});
ctx.window = ctx;
vm.runInContext(html.slice(html.indexOf("const SHARP ="), html.indexOf("// ── SAVE / LOAD")), ctx);
vm.runInContext(html.slice(html.indexOf("const SHEET_KEY_NOTES"), html.indexOf("// Fallback pelo tom/capo")), ctx);

const { shiftText, shiftToken, detectSheetShiftToSummary } = ctx;
const legacyShift = (value, steps) => !steps && !/[DG]b/.test(value) ? value :
  value.split("\n").map(line => line.replace(/[A-G][#b]?[a-z0-9#()\/]*/g, token => shiftToken(token, steps))).join("\n");
const cases = [
  "Dbm7 Gb/Bb Am7(9) C7M D/F#",
  "C   G  F#m/A (3x)\r\nE7(#9) Gsus4 Bbadd9",
  "[Intro] Eb | Ab7M  F7(b9)\nCm G#dim E/B"
];
for(const value of cases)for(let shift=-11;shift<=11;shift++)assert.equal(shiftText(value,shift),legacyShift(value,shift));

const summary = { sections: [{ lines: [{ chords: ["D","A","Bm","G","Em","F#m"].map(chord=>({chord})) }] }] };
const text = ("C G Am F Dm Em (2x)\n").repeat(180);
assert.equal(detectSheetShiftToSummary(text,{summary},summary),2,"cifra repetida encontra o mesmo deslocamento");
assert.equal(parsed,6,"analisa cada símbolo de acorde uma vez, mesmo em cifra extensa");
assert.equal(summaries,0,"reaproveita o resumo que a tela já preparou");
assert.equal(detectSheetShiftToSummary(text,{summary}),2,"outras entradas ainda podem fornecer só a música");
assert.equal(parsed,6,"mudar a apresentação da mesma cifra não reanalisa seu texto");
assert.equal(detectSheetShiftToSummary("D A Bm G Em F#m", {summary},summary),0,"uma edição invalida a análise anterior");
assert.equal(parsed,12,"o texto novo é lido");
assert.equal(detectSheetShiftToSummary("C F#\n",{summary:{sections:[{lines:[{chords:[{chord:"D"},{chord:"Ab"}]}]}]}}),null,"um empate entre tons continua inconclusivo");
assert.equal(detectSheetShiftToSummary("C G",{summary:{sections:[{lines:[{chords:[{chord:"D"}]}]}]}}),null,"evidência insuficiente não sugere alterar o tom");
console.log("song-key-work-reuse: OK (mesma grafia e transposição, ambiguidade preservada, sem reanálise)");
