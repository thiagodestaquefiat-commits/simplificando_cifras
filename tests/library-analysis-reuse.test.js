const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'js', name), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));
const values = new Map(), reads = [], normalized = [];
let clears = 0;
const context = vm.createContext({window:{storage:{
  get(key, fallback){reads.push(key);return values.has(key) ? copy(values.get(key)) : fallback;},
  set(key, value){values.set(key, copy(value));return true;},
  remove(key){values.delete(key);return true;}
}}, analysisRuns:0});
vm.runInContext(read('tablature.js').replace('function extract(value){', 'function extract(value){analysisRuns++;'), context);
for(const file of ['song-metadata.js', 'song-model.js', 'song-repository.js']) vm.runInContext(read(file),context);
const {tablature:tab,songModel:model,songRepository:repo} = context.window;
const plain = 'G D Em C\nUm louvor sem tablatura e outra linha sem tablatura';
const almostTab = (index) => `A: Versão - ${index}\nG D\nLetra sem cordas`; // candidato, mas sem quatro linhas válidas
const withTab = `[Riff 1]\r\n e4:--3---\r\n B3:--3---\r\n G3:--4---\r\n D3:--5---\r\n A2:--5---\r\n E2:--3---\r\n\r\nG D\r\n${plain}`;
const song = (id, content) => ({id,title:`Música ${id}`,fullChordSheet:{content,source:'user_text'}});

tab.prepareSong(song('plain',plain));
assert.equal(context.analysisRuns,0,'cifra sem linhas possíveis não aciona o parser');
const batch = Array.from({length:32},(_,index)=>song(`c${index}`,almostTab(index)));
model.normalizeCollection(batch);
assert.equal(context.analysisRuns,32);
model.normalizeCollection(copy(batch));
assert.equal(context.analysisRuns,32,'a análise negativa é reaproveitada além das últimas três músicas');

const first=model.create(song('riff',withTab));
assert.equal(first.tablature.sections[0].title,'Riff 1');
assert.equal(first.tablature.sections[0].instrument,'guitar');
assert.match(first.fullChordSheet.content,/Um louvor/);
assert.doesNotMatch(first.fullChordSheet.content,/e4:/);
first.tablature.sections[0].content='uma alteração local não pode contaminar o cache';
const reused=model.create({...song('outro',withTab),artist:'Outra versão',capo:'2'});
assert.equal(context.analysisRuns,33,'a mesma análise de texto pode servir a duas músicas');
assert.equal(reused.artist,'Outra versão');
assert.equal(reused.tablature.capo,2);
assert.match(reused.tablature.sections[0].content,/--3---/);
const edited=model.create(song('riff',withTab.replace(/--3---/g,'--7---')));
assert.equal(context.analysisRuns,34,'mudou o texto, não reutiliza a versão antiga');
assert.match(edited.tablature.sections[0].content,/--7---/);
tab.clearPresentationCache();
tab.prepareSong(song('riff',withTab));
assert.equal(context.analysisRuns,35);

tab.clearPresentationCache();
const beforeLimit=context.analysisRuns;
for(let index=0;index<400;index++)tab.prepareSong(song(index,almostTab(index)));
tab.prepareSong(song('última',almostTab(399)));
tab.prepareSong(song('primeira',almostTab(0)));
assert.equal(context.analysisRuns,beforeLimit+401,'guarda o uso recente e descarta a entrada antiga ao atingir o limite');
const bulky=`Afinação: ${'a'.repeat(7000)}\n${('[Riff]\nE|--0--\nA|--0--\nD|--0--\nG|--0--\n\n').repeat(90)}`;
tab.clearPresentationCache();
const beforeBulky=context.analysisRuns;
assert.equal(tab.prepareSong(song('muitos trechos',bulky)).tablature.sections.length,90);
tab.prepareSong(song('muitos trechos',bulky));
assert.equal(context.analysisRuns,beforeBulky+2,'uma análise sozinha não pode ocupar mais do que o orçamento');

const structured=model.create({title:'Partitura',fullChordSheet:{content:plain,sections:[{nome:'Intro',linhas:[{letra:'Artista: Minha banda'},{letra:'Compositor: Outra pessoa'}]}]}});
assert.equal(structured.artist,'Minha banda');
assert.equal(structured.composer,'Outra pessoa');
assert.equal(structured.fullChordSheet.sections[0].linhas.length,0);
const revisedBpm=model.create({title:'Nova versão',bpm:88,fullChordSheet:{content:'G D\nLetra',bpmEvidenceText:'75 bpm'}});
assert.equal(revisedBpm.bpm,88,'a análise não substitui metadados e escolhas particulares da versão');

context.window.tablature={...tab,clearPresentationCache(){clears++;tab.clearPresentationCache();}};
context.window.songModel={...model,normalizeCollection(collection,options){normalized.push(collection.length);return model.normalizeCollection(collection,options);}};
values.set('sc_songs_v1',[song('comum',plain),song('só-local',plain)]);
values.set('sc_legacy_library_owner_v1','A');
values.set('sc_personal_song_caches_v1',{A:[{...song('comum',plain),key:'G'}],B:[{...song('outra-conta',plain),key:'D'}]});
repo.load([]);
normalized.length=0;
const activatedA=repo.activateOwner('A',[],[]);
assert.equal(activatedA.migrationCandidate,true);
assert.deepEqual([...activatedA.songs.map(item=>item.id)],['comum','só-local']);
assert.equal(activatedA.songs[0].key,'G','versão da conta conserva prioridade');
assert.deepEqual(normalized,[2,1],'a fusão usa as listas que já foram normalizadas');
reads.length=normalized.length=0;
const activatedB=repo.activateOwner('B',activatedA.songs,[]);
assert.deepEqual([...activatedB.songs.map(item=>item.id)],['outra-conta']);
assert.equal(activatedB.migrationCandidate,false);
assert.deepEqual(normalized,[1]);
assert.ok(!reads.includes('sc_songs_v1'),'não reanalisa a biblioteca legada de outra conta');
assert.equal(clears,2,'o cache de análise é liberado nas trocas de conta');
console.log('library-analysis-reuse: OK (análise exata reutilizada, invalidação, limites, preferências, legado e isolamento por conta)');
