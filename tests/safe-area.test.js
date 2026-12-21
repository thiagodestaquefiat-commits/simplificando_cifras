// App desenhado por baixo das barras do Android com margem zero (Galaxy A14 / S21 Ultra, 20/12/2026).
const assert=require('node:assert/strict'),fs=require('node:fs');
const {compute}=require('../js/safe-area.js');
const base={android:true,fullscreen:false,innerHeight:853,innerWidth:384,screenHeight:853,screenWidth:384,insets:[0,0,0,0],typing:false,active:false,angle:0};
const run=extra=>compute({...base,...extra});
assert.deepEqual(run({}),{top:30,right:0,bottom:48,left:0},'tela inteira com margem zero: protege');
assert.equal(run({innerHeight:778}),null,'app que já respeita as barras: nada muda');
assert.equal(run({insets:[27,0,48,0]}),null,'aparelho informa a margem: vale a dele');
assert.equal(run({android:false}),null,'iPhone e computador: nada muda');
assert.equal(run({fullscreen:true}),null,'tela cheia de verdade: sem barras');
assert.ok(run({innerHeight:500,typing:true,active:true}),'teclado aberto: mantém');
assert.equal(run({innerHeight:500,typing:false,active:true}),null,'tela dividida: não vale');
assert.deepEqual(run({innerHeight:384,innerWidth:853,angle:90}),{top:30,right:48,bottom:0,left:0});
assert.deepEqual(run({innerHeight:384,innerWidth:853,angle:270}),{top:30,right:0,bottom:0,left:48});
const css=['index.html',...fs.readdirSync('css').map(f=>'css/'+f),...fs.readdirSync('js').filter(f=>f.endsWith('.css')).map(f=>'js/'+f)];
for(const file of css)assert.doesNotMatch(fs.readFileSync(file,'utf8'),/(?<!--roudy-safe-(?:top|right|bottom|left),)env\(safe-area-inset-/,file+': use var(--roudy-safe-*,env(...))');
console.log('safe-area.test.js: OK');
