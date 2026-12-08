const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = {};
vm.createContext(context);
vm.runInContext(fs.readFileSync('js/closing-suggestions.js', 'utf8'), context);
const { closingSuggestions } = context;

const song = (id, title, key, lyrics, extra = {}) => ({ id, title, key, updatedAt: '1', blocos: lyrics.split('\n').map(l => ({ l, c: '' })), ...extra });
const cruz = song(1, 'Ao Pé da Cruz', 'D', 'No calvário Jesus morreu por mim\nSeu sangue me lavou na cruz\nO Cordeiro foi ferido em meu lugar\nSua graça me alcançou e o perdão me libertou\nNa cruz eu encontrei a vida');
const sangue = song(2, 'Sangue Precioso', 'G', 'O sangue do Cordeiro tem poder\nNa cruz do calvário ele venceu\nPor sua graça fui perdoado\nMeu pecado foi lavado pelo sangue\nEu canto ao Cordeiro que morreu');
const fiel = song(3, 'Deus é Fiel', 'D', 'Tu és fiel Senhor, fiel em tudo\nTuas promessas nunca falham\nTua aliança permanece para sempre\nFiel tu és em cada estação\nCumpres a tua palavra');
const fogo = song(4, 'Fogo Santo', 'D', 'Derrama teu fogo sobre nós\nEspírito Santo vem nos avivar\nSopra o vento da renovação\nQue a chuva caia sobre a terra\nAcende a chama em nosso coração');
const cruz2 = song(5, 'Rude Cruz', 'E', 'Rude cruz onde Cristo morreu\nNo calvário seu sangue verteu\nO Cordeiro de Deus me salvou\nPor sua graça e perdão\nA cruz é minha glória');
const semLetra = song(6, 'Só Resumo', 'D', 'D A Bm G');
const copia = song(7, 'ao pe da cruz', 'D', cruz.blocos.map(b => b.l).join('\n'));

const result = closingSuggestions.suggest({ reference: cruz, targetKey: 'D', candidates: [sangue, fiel, fogo, cruz2, semLetra, copia, cruz], excludeIds: [1], limit: 3 });
const ids = result.map(item => item.song.id);
assert.ok(ids.includes(2) && ids.includes(5), 'músicas sobre a cruz aparecem mesmo com nomes diferentes');
assert.ok(!ids.includes(4), 'tema diferente (Espírito Santo) não entra');
assert.ok(!ids.includes(6), 'música sem letra não é sugerida');
assert.ok(!ids.includes(7) && !ids.includes(1), 'a própria música (ou cópia com mesmo nome) não é sugerida');
assert.ok(result.length <= 3);
assert.ok(result[0].sharedThemes.includes('cruz'));

assert.equal(closingSuggestions.semitonesTo('G', 'D'), 7, 'G → D');
assert.equal(closingSuggestions.semitonesTo('E', 'D'), 10, 'E → D');
assert.equal(closingSuggestions.semitonesTo('C', 'Am'), 0, 'C e Am são relativos');
assert.equal(closingSuggestions.semitonesTo('Bm', 'D'), 0);
assert.equal(closingSuggestions.semitonesTo('Em', 'Bm'), 7);
assert.equal(closingSuggestions.keyDistance('E', 'D'), 2);

const full = { id: 9, title: 'Completa', key: 'D', fullChordSheet: { content: '[Intro] D A\nD        A\nNa cruz do calvário\nBm   G\nSeu sangue me lavou' } };
const lyrics = closingSuggestions.lyricsOf(full);
assert.match(lyrics, /calvário/);
assert.doesNotMatch(lyrics, /\bBm\b/, 'linhas de acordes não contam como letra');

const html = fs.readFileSync('index.html', 'utf8');
assert.match(html, /<script src="js\/closing-suggestions\.js\?v=\d+"><\/script>/, 'o módulo é carregado');
assert.match(html, /eventClosingSuggestionsMarkup\(event,availableItems/, 'o repertório mostra as sugestões após a última música');
assert.match(html, /function addClosingSuggestionToEvent\(/);
console.log('closing-suggestions ok');
const markupSource = html.slice(html.indexOf('function eventClosingSuggestionsMarkup('), html.indexOf('function addClosingSuggestionToEvent('));
assert.doesNotMatch(markupSource, /if\(!canShared/, 'todos os membros veem as sugestões');
assert.match(markupSource, /\$\{canShared\?`<button type="button" onclick="addClosingSuggestionToEvent/, 'só o líder vê o botão de adicionar');
assert.match(html.slice(html.indexOf('function addClosingSuggestionToEvent('), html.indexOf('function openEventOrderSheet(')), /eventModel\.canEditShared\(event,actor\.id\)/, 'adicionar continua exigindo o líder');
console.log('closing-suggestions permissões ok');

// Encerramento pela pregação (Thiago, 06-07/12/2026): versículo, palavra-chave ou frase -> 3 a 5 louvores.
{
  const lib = [cruz, sangue, fiel, fogo, cruz2, semLetra,
    song(10, 'Grande é o Senhor', 'A', 'Tua fidelidade é grande\nTuas misericórdias se renovam a cada manhã\nGrande é a tua fidelidade\nNunca falhou nem falhará\nSempre fiel ao teu povo'),
    song(11, 'Príncipe da Paz', 'C', 'Maravilhoso Conselheiro\nDeus forte, Pai da eternidade\nPríncipe da paz és tu\nO governo está sobre os teus ombros\nTeu reino não terá fim')];
  const byWord = closingSuggestions.searchByWord({ query: 'fidelidade', candidates: lib, targetKey: 'D' });
  assert.equal(byWord[0].song.id, 10, 'palavra-chave acha a música pela letra');
  assert.match(byWord[0].matchLine, /fidelidade/i, 'mostra o trecho da letra que combina');
  assert.ok(byWord.length <= 5);
  assert.ok(!byWord.some(item => item.song.id === 6), 'música sem letra não entra');

  const phrase = closingSuggestions.searchByWord({ query: 'o sangue do Cordeiro tem poder', candidates: lib, excludeIds: [2] });
  assert.ok(phrase.length && phrase.every(item => item.song.id !== 2), 'frase acha pelo tema e respeita o repertório');
  assert.ok(phrase.slice(0, 2).some(item => [1, 5].includes(item.song.id)));

  assert.ok(closingSuggestions.looksLikeReference('Isaías 9:6'));
  assert.ok(closingSuggestions.looksLikeReference('Sl 23'));
  assert.ok(closingSuggestions.looksLikeReference('1 Coríntios 13.4-7'));
  assert.ok(!closingSuggestions.looksLikeReference('graça'));
  assert.deepEqual(closingSuggestions.searchByWord({ query: 'Isaías 9:6', candidates: lib }).length, 0, 'offline, só a referência não basta');
  const verse = closingSuggestions.searchByWord({ query: 'Isaías 9:6', words: ['maravilhoso', 'conselheiro', 'paz'], themes: ['adoracao'], candidates: lib });
  assert.equal(verse[0].song.id, 11, 'com as palavras da IA, o versículo acha a música');
  assert.deepEqual(closingSuggestions.searchByWord({ query: 'xyzabc', candidates: lib }), [], 'sem relação não sugere nada');
  console.log('closing-suggestions busca pela pregação ok');
}

// "Algo novo" não pode trazer música que só tem a palavra "novo" (ex.: Boate Azul).
{
  const lib = [
    song(20, 'Algo Novo', 'C', 'Eu quero viver algo novo\nUm mover do teu espírito\nAlgo novo em nós\nRenova o coração\nFaz novas todas as coisas'),
    song(21, 'Teu Toque', 'A', 'Faz algo novo em mim\nTeu toque me transforma\nSenhor eu me rendo\nVem me renovar\nMeu coração é teu'),
    song(22, 'Boate Azul', 'C', 'Doente de amor procurei remédio na vida noturna\nCom a flor da noite em uma boate aqui na zona sul\nA dor do amor é com outro amor que a gente cura\nVim curar a dor deste mal de amor na boate azul\nE sozinho de novo'),
    song(23, 'Azusa', 'Dm', 'Podes fazer de novo neste povo\nComo em Azusa derrama teu fogo\nQueremos ver o teu poder\nSopra o vento do avivamento\nAviva tua obra'),
  ];
  const ids = closingSuggestions.searchByWord({ query: 'Algo novo', candidates: lib }).map(item => item.song.id);
  assert.ok(ids.includes(20) && ids.includes(21), 'acha as que têm "algo novo"');
  assert.ok(!ids.includes(22) && !ids.includes(23), 'uma palavra comum ("novo") sozinha não basta');
  console.log('closing-suggestions frase de 2 palavras ok');
}

// Thiago, 08/12/2026: buscar "amor" trazia música secular. Só entra letra que fala de Deus.
{
  const lib = [
    song(30, 'Boate Azul', 'C', 'Doente de amor procurei remédio na vida noturna\nCom a flor da noite em uma boate aqui na zona sul\nA dor do amor é com outro amor que a gente cura\nVim curar a dor deste mal de amor na boate azul\nE sozinho de novo eu choro de amor'),
    song(31, 'Evidências', 'G', 'Quando eu digo que deixei de te amar\nÉ porque eu te amo\nQuando eu digo que não quero mais você\nÉ porque eu te quero\nMeu Deus como é grande esse amor'),
    song(32, 'Tão Grande Amor', 'D', 'Tão grande amor que me alcançou\nJesus me amou primeiro\nNa cruz provou o seu amor\nTeu amor me constrange Senhor\nPara sempre te amarei'),
    song(33, 'Amor Sem Fim', 'E', 'Teu amor por mim não tem fim\nMe amas como sou\nTua misericórdia me cerca\nMe rendo ao teu amor\nNada pode me separar'),
  ];
  const ids = closingSuggestions.searchByWord({ query: 'amor', candidates: lib }).map(item => item.song.id);
  assert.ok(ids.includes(32) && ids.includes(33), 'louvores sobre amor aparecem');
  assert.ok(!ids.includes(30) && !ids.includes(31), 'música secular (mesmo com "meu Deus") não entra');
  const byRef = closingSuggestions.suggest({ reference: lib[2], candidates: lib, excludeIds: [32] }).map(item => item.song.id);
  assert.ok(!byRef.includes(30) && !byRef.includes(31), 'sugestão automática também ignora secular');
  console.log('closing-suggestions sem música secular ok');
}
