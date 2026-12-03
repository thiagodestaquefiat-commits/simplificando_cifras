const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const c={};c.window=c;vm.runInNewContext(fs.readFileSync('js/context-card-presentation.js','utf8'),c);
const present=c.contextCardPresentation.present;
const model=(actionType,evidence)=>({title:'Evento amanhã',description:'Confira o repertório.',actions:[{label:'Abrir evento'}],contextAction:{actionType,evidence}});
let m=model('REVIEW_CHANGED_SONG',{relevantChanges:[{type:'KEY_CHANGED',before:'A',after:'G'}]});let p=present(m);assert.equal(p.visual.kind,'key');assert.equal(p.visual.after,'G');assert.equal(p.actions,m.actions);assert.ok(!JSON.stringify(p).includes('vocalista'));
m=model('OPEN_UPCOMING_EVENT',{changedCount:3,preparationState:'CHANGED_AFTER_REVIEW'});p=present(m);assert.equal(p.visual.value,3);assert.equal(p.title,'músicas para revisar.');
for(const preparationState of ['UNKNOWN',undefined]){m=model('OPEN_UPCOMING_EVENT',{changedCount:3,preparationState});assert.equal(present(m),m);}
m=model('OPEN_UPCOMING_EVENT',{changedCount:0,pendingCount:3,preparationState:'UNKNOWN'});assert.equal(present(m),m);
m=model('CHECK_EVENT_CHANGES',{changeCount:2});assert.equal(present(m).visual.kind,'editorial');
m=model('REVIEW_CHANGED_SONG',{evidenceIncomplete:true,relevantChanges:[{type:'KEY_CHANGED',before:'A',after:'G'}]});assert.equal(present(m),m);
console.log('context-card-presentation.test.js: OK');
