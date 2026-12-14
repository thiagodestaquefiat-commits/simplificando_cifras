const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('index.html');
const ctx = vm.createContext({console, musicas:[], noteIdx:()=>0, shiftText:text=>text});
ctx.window = ctx;
for (const file of ['js/instruments/instrument-definitions.js','js/instruments/multi-instrument-chord-library.js','js/song-metadata.js','js/tablature.js','js/editor/song-format.js','js/event-model.js']) vm.runInContext(read(file),ctx,{filename:file});
vm.runInContext(html.slice(html.indexOf('function eventKeyShift('),html.indexOf('// MANUTENÇÃO: Materialize tom/capo atuais')),ctx);

const base = {id:'repetida',title:'Canção original',key:'G',capo:'3',blocos:[{l:'Verso',c:'G D'}]};
const editorSong = {...base,key:'C',editorData:{sections:[],originalKey:'A',capo:4}};
const revisions={old:'2026-12-04T00:00:00Z',latest:'2026-12-08T00:00:00Z'};
const sources={legado:base,'cache-offline':{...base,title:'Só na cópia offline',key:'B'},'só-texto':{...base,title:'Música da escala',key:'C',capo:''}};
let sourceReads=[];
ctx.eventSongSource=(_event,item)=>{sourceReads.push(item.id);return item.shared.songData||sources[item.id]||null;};
const event=ctx.eventModel.create({id:'escala',leaderId:'lider',members:[{id:'lider'},{id:'membro'}],
  repertoire:[
    {id:'banda',songId:'repetida',shared:{title:'Arranjo da banda',key:'F#',capo:'2',songData:base},personalEdits:{membro:{title:'Meu arranjo',key:'A',capo:'5',notes:'Só para mim',songData:{...base,key:'A'},updatedAt:revisions.latest}}},
    {id:'banda-atualizou',songId:'repetida',shared:{title:'Novo da banda',key:'D',notes:'Nota oficial',capo:'0',songData:base},personalEdits:{membro:{title:'Minha versão antiga',key:'E',notes:'Não aparece',updatedAt:revisions.old}}},
    {id:'dados-do-editor',songId:'só-evento',shared:{songData:editorSong}},
    {id:'legado',songId:'biblioteca-local',shared:{capo:'1'}},
    {id:'cache-offline',songId:'fora-biblioteca'},
    {id:'só-texto',songId:'texto',shared:{chordSheet:'G D\nVerso'}},
    {id:'indisponível',songId:'sem-fonte'}
  ],notifications:[{songId:'repetida',changeType:'KEY_CHANGED',createdAt:'2026-12-06T00:00:00Z'}]});

function expectedRows(userId){
  return Array.from(event.repertoire).filter(item=>ctx.eventSongSource(event,item)).map(item=>{
    const source=ctx.eventSongSource(event,item),effective=ctx.eventModel.effectiveRepertoireItem(event,item.id,userId).effective;
    const variant=ctx.eventSongVariant(event,item,userId);
    return {id:item.id,title:variant.title,key:effective.key||variant.originalKey||variant.key||'—',capo:effective.capo||variant.capo||'—',notes:effective.notes||'',sharedKey:item.shared.key||ctx.eventSongModel(source,item.shared).originalKey||source.key||''};
  });
}
const expected = new Map(['membro','lider'].map(id=>[id,expectedRows(id)]));
for(const user of ['membro','lider'])for(const item of event.repertoire){
  assert.deepEqual(ctx.eventModel.effectiveResolvedItem(event,item,user),ctx.eventModel.effectiveRepertoireItem(event,item.id,user));
}
const before=JSON.stringify(event);
let heavyCalls=0;
const realFormat=ctx.songFormat;
ctx.songFormat={...realFormat,fromLegacy(...args){heavyCalls++;return realFormat.fromLegacy(...args);},sectionsFromSimpleText(...args){heavyCalls++;return realFormat.sectionsFromSimpleText(...args);}};
for(const user of ['membro','lider']){
  sourceReads=[];
  const rows=ctx.eventRepertoireRows(event,user);
  const visible=Array.from(rows,({item,...fields})=>({id:item.id,...fields}));
  assert.deepEqual(visible,expected.get(user),'projeção leve preserva o que líder e membro enxergavam');
  assert.deepEqual(sourceReads,['legado','cache-offline','só-texto','indisponível'],'fontes legadas continuam no caminho de compatibilidade');
  assert.equal(heavyCalls,0,'lista não interpreta a cifra completa de nenhuma fonte já disponível');
}
assert.equal(JSON.stringify(event),before,'montar a lista não altera os dados da escala');
assert.match(ctx.eventSongVariant(event,event.repertoire[0],'membro').title,/Meu arranjo/);
assert.ok(heavyCalls>0,'detalhe da música continua usando a preparação completa');
console.log('event-repertoire-light: OK (metadados, versão pessoal, aviso oficial, cópia offline, legado e cifra no detalhe)');
