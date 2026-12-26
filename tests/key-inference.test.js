// Tom estimado pelos acordes: mesmos exemplos de backend/tests/test_key_inference.py.
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const context = { console }; context.window = context; vm.createContext(context);
vm.runInContext(fs.readFileSync('js/key-inference.js', 'utf8'), context);
const { infer, conflicts, transpose } = context.keyInference, list = text => text.split(' ');
for (const [chords, key] of [['D A E', 'A'], ['D A E D A E', 'A'], ['D A E D A E D A D', 'A'], ['G Em C D', 'G'], ['C G Am F', 'C'], ['Am F C G Am', 'Am'], ['F# C# Ebm B', 'F#'], ['C G D C G C', 'G'], ['C F C G', 'C']]) assert.equal(infer(list(chords)), key, chords);
assert.equal(infer([]), null);
assert.equal(conflicts('C', list('D A E')), true, '"Quando ele vem": C não combina com D A E');
assert.equal(conflicts('A', list('F#9 C# B9 C# Ebm')), true, 'medley em F# salvo como A');
for (const [key, chords] of [['A', 'D A E'], ['D', 'D A E'], ['G', 'G F C D'], ['Am', 'Am F G E'], ['C', 'G D']]) assert.equal(conflicts(key, list(chords)), false, key + ': ' + chords);
assert.equal(transpose('C', 2), 'D'); assert.equal(transpose('Am', -3), 'F#m'); assert.equal(transpose('A', 1), 'Bb');
console.log('key-inference.test.js: OK');
