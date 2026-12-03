const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('index.html','utf8'),messages=[],saved=new Map();let timer;
const c={appCurrentUser:{id:'a'},currentDetailId:'song',stageMode:false,window:{AudioContext:function(){}},document:{hidden:false,querySelector:()=>({getClientRects:()=>[{}]})},storage:{get:(key,fallback)=>saved.get(key)??fallback,set:(key,value)=>saved.set(key,value)},showToast:message=>messages.push(message),clearTimeout(){timer=null},setTimeout:fn=>(timer=fn,1)};
vm.createContext(c);vm.runInContext(source.slice(source.indexOf('let chordAudioHintTimer=0;'),source.indexOf('\nfunction chordPreviewFigure')),c);
c.maybeShowChordAudioHint();assert.equal(messages.length,0);timer();assert.equal(messages[0],'Toque em um acorde para ouvir como ele soa.');c.maybeShowChordAudioHint();assert.equal(timer,null,'shown once per account');
c.appCurrentUser={id:'b'};c.stageMode=true;c.maybeShowChordAudioHint();assert.equal(timer,null,'never in Stage');c.stageMode=false;c.maybeShowChordAudioHint();c.appCurrentUser={id:'c'};timer();assert.equal(messages.length,1,'account switch cancels late hint');
console.log('chord-audio-hint.test.js: OK');
