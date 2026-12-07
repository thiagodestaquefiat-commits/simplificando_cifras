// Thiago, 07/12/2026: riff, solo e linhas de tablatura apareciam na Letra e cifra e na Letra
// com setas e espaços quebrados. Pedaços de tablatura saem das duas páginas; a letra fica.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');
const slice = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
const source = slice('const TAB_ARROW_CHARS=', 'function renderLyricsReadingRows(');
const context = {
  songFormat: { cleanSheetLine: value => String(value == null ? '' : value), isSectionName: value => /^(intro|solo|riff|refr[aã]o|verso)\s*:?$/i.test(String(value).trim()) },
};
vm.createContext(context);
vm.runInContext(`const SHEET_SECTION_LINE={test(value){const text=String(value||'').trim();if(!text)return false;if(songFormat.isSectionName(text))return true;const tagged=text.match(/^\\[([^\\]]{1,40})\\]:?$/);return !!tagged&&tagged[1].trim().split(/\\s+/).length<=3}};\n${source}\nthis.api={isTablatureMarkerLine,withoutTablatureLines,headingOnlyAnnouncesTablature};`, context);
const { isTablatureMarkerLine, withoutTablatureLines, headingOnlyAnnouncesTablature } = context.api;

[
  'E|-----------------|',
  'e|---3---5h7---|  (2x)',
  'B|--1--0--------|',
  '|----3----5----|',
  'Parte 1 de 3',
  'Parte 3 de 3 - 2x',
  '↓ ↓ ↑ ↑ ↓ ↑',
  '( ↓  ↑  ↓  ↑ )',
  ' E|---0--- ',
].forEach(line => assert.ok(isTablatureMarkerLine(line), `pedaço de tablatura: ${JSON.stringify(line)}`));

[
  'Eu me rendo a Ti',
  'E eu me despedi',
  'Ele abriu mão de Sua glória',
  'C   G   Am   F',
  'Parte de mim',
  '',
].forEach(line => assert.ok(!isTablatureMarkerLine(line), `letra/cifra continua: ${JSON.stringify(line)}`));

assert.equal(withoutTablatureLines('E|---3---|'), '');
assert.equal(withoutTablatureLines('Letra boa\nE|---3---|\n↓ ↑ ↓ ↑'), 'Letra boa');

const rows = ['[Riff]', 'Parte 1 de 2', 'E|---3---|', 'B|---1---|', '', '[Refrão]', 'C   G', 'Santo, santo'];
assert.ok(headingOnlyAnnouncesTablature(rows, 0), 'título de um riff só com tablatura sai junto');
const withChords = ['[Solo]', 'Parte 1 de 3', '   Dm7       C/E', 'E|-----------|'];
assert.ok(!headingOnlyAnnouncesTablature(withChords, 0), 'se o trecho tem acordes, o título fica');
assert.ok(!headingOnlyAnnouncesTablature(['[Refrão]', 'Santo, santo'], 0));

const renderRows = slice('const renderRows=content=>', 'const chunks=splitFullSheetSections(sheet)');
assert.match(renderRows, /if\(isTablatureMarkerLine\(text\)\)return '';/, 'Letra e cifra pula pedaço de tablatura');
assert.match(renderRows, /if\(lastBlank\)return '';/, 'linhas em branco seguidas viram uma só');
assert.match(renderRows, /!isTablatureMarkerLine\(next\)/, 'acorde não é colado em linha de tablatura');
const structured = slice('const structured=sheet.sections.map(', 'const renderRows=content=>');
assert.match(structured, /letra:withoutTablatureLines\(original\.letra\)/, 'cifra estruturada também tira a tablatura');
console.log('tablature-fragments.test.js: OK');
