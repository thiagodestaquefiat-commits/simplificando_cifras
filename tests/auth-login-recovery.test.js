const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('js/app-auth.js','utf8');
function harness(){
  const calls={fetch:0,oauth:0,clients:0,scripts:[],timers:[],removed:0},data=new Map();
  let failNetwork=false,failStorage=false,disabled=false;
  const auth={getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{}}}),signInWithOAuth:async()=>{calls.oauth++;return {};}};
  const w={navigator:{onLine:true},location:{href:'https://roudy.test/'},console:{error(){}},
    setTimeout(fn,ms){const timer={fn,ms,active:true};calls.timers.push(timer);return timer;},clearTimeout(t){if(t)t.active=false;},
    apiConfig:{authEndpoint:()=>'/config'},
    localStorage:{getItem:k=>data.get(k)||null,setItem(k,v){if(failStorage)throw Error('quota');data.set(k,v);}},
    fetch:async()=>{calls.fetch++;if(failNetwork)throw Error('network');return {ok:true,json:async()=>({enabled:!disabled,supabaseUrl:'https://project.supabase.co',supabaseAnonKey:'public-example'})};}};
  const sdk={createClient(){calls.clients++;return {auth};}};
  const document={createElement:()=>({remove(){calls.removed++;}}),head:{appendChild(s){calls.scripts.push(s);}}};
  vm.runInNewContext(source,{window:w,document,URL,Promise,Set,Error});
  return {w,calls,data,sdk,network:fail=>failNetwork=fail,quota:fail=>failStorage=fail,disabled:()=>disabled=true};
}
const tick=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
(async()=>{
  const net=harness();net.w.supabase=net.sdk;net.network(true);
  await net.w.appAuth.initialize();
  await assert.rejects(net.w.appAuth.signInWithGoogle(),/Verifique sua conexão/);
  net.network(false);await net.w.appAuth.signInWithGoogle();
  assert.equal(net.calls.oauth,1);assert.equal(net.w.appAuth.getState().error,null);

  const slow=harness(),initial=slow.w.appAuth.initialize();await tick();
  assert.equal(slow.calls.scripts.length,1);
  const a=slow.w.appAuth.signInWithGoogle(),b=slow.w.appAuth.signInWithGoogle();
  assert.equal(a,b,'toques concorrentes compartilham um único login');
  await tick();assert.equal(slow.calls.oauth,0);
  slow.w.supabase=slow.sdk;slow.calls.scripts[0].onload();await Promise.all([initial,a,b]);
  assert.equal(slow.calls.clients,1);assert.equal(slow.calls.oauth,1);

  const timeout=harness(),pending=timeout.w.appAuth.initialize();await tick();
  timeout.calls.timers.find(t=>t.active&&t.ms===15000).fn();await pending;
  assert.equal(timeout.calls.removed,1);
  const retry=timeout.w.appAuth.signInWithGoogle();await tick();
  assert.equal(timeout.calls.scripts.length,2,'novo toque repete o download que expirou');
  timeout.w.supabase=timeout.sdk;timeout.calls.scripts[1].onload();await retry;
  assert.equal(timeout.calls.oauth,1);assert.equal(timeout.w.appAuth.getState().error,null);

  const blocked=harness();blocked.w.supabase=blocked.sdk;blocked.quota(true);
  blocked.data.set('sc_public_auth_config_v1','invalid-json');
  await blocked.w.appAuth.signInWithGoogle();assert.equal(blocked.calls.oauth,1,'cache corrompido/quota não bloqueiam preparação online');
  const disabled=harness();disabled.disabled();
  await assert.rejects(disabled.w.appAuth.signInWithGoogle(),/não foi configurado/);
  const offline=harness();offline.w.navigator.onLine=false;
  await assert.rejects(offline.w.appAuth.signInWithGoogle(),/Conecte-se/);assert.equal(offline.calls.fetch,0);
  console.log('auth-login-recovery: OK (rede, SDK lento/timeout, retry, concorrência, cache, offline e configuração ausente)');
})().catch(e=>{console.error(e);process.exitCode=1;});

// Thiago, 08/12/2026: sem internet as playlists mostravam "0 músicas". O celular dizia estar "online",
// o login não conseguia ser confirmado e a biblioteca da conta não abria. Com sessão salva, segue offline.
(async()=>{
  const assert=require('node:assert/strict');const fs=require('node:fs');const vm=require('node:vm');
  const source=fs.readFileSync(require('node:path').resolve(__dirname,'..','js/app-auth.js'),'utf8');
  function run({saved,sdkFails=true}){
    const store=new Map([['sc_public_auth_config_v1',JSON.stringify({enabled:true,provider:'supabase',supabaseUrl:'https://abc.supabase.co',supabaseAnonKey:'anon'})]]);
    if(saved)store.set('sb-abc-auth-token',JSON.stringify(saved));
    const timers=[];
    const w={navigator:{onLine:true},location:{href:'https://roudy.test/'},console:{error(){}},history:{replaceState(){}},
      setTimeout:(fn,ms)=>{timers.push(ms);return 1;},clearTimeout(){},addEventListener(){},
      localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k),key:i=>[...store.keys()][i]??null,get length(){return store.size;}},
      apiConfig:{authEndpoint:s=>'https://api.test/api/auth'+s},fetch:async()=>{throw new Error('sem rede');},
      supabase:sdkFails?undefined:{createClient:()=>({auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),getSession:async()=>({data:{session:null},error:new Error('Failed to fetch')})}})}};
    const doc={title:'ROUDY',head:{appendChild(el){setTimeout(()=>el.onerror&&el.onerror(),0);}},createElement:()=>({})};
    const ctx=vm.createContext({window:w,URL,Promise,Error,Set,Map,JSON,document:doc,setTimeout,clearTimeout});
    vm.runInContext(source,ctx);return {w,timers};
  }
  const session={access_token:'velho',refresh_token:'r',user:{id:'thiago',email:'t@x.com',user_metadata:{full_name:'Thiago'}}};
  const sdkDown=run({saved:session});
  const a=await sdkDown.w.appAuth.initialize();
  assert.equal(a.authenticated,true,'SDK do login não carregou (sem rede de verdade): segue com a sessão salva');
  assert.equal(a.user.id,'thiago');
  assert.ok(sdkDown.timers.includes(45000),'tenta confirmar o login de novo depois');
  const refreshFails=run({saved:session,sdkFails:false});
  assert.equal((await refreshFails.w.appAuth.initialize()).authenticated,true,'token vencido sem conseguir renovar: segue com a sessão salva');
  const noSession=run({saved:null});
  const b=await noSession.w.appAuth.initialize();
  assert.equal(b.authenticated,false,'sem sessão salva continua deslogado');
  assert.ok(b.error,'e mostra o erro de login normalmente');
  console.log('auth-login-recovery: sessão salva funciona sem internet OK');
})().catch(error=>{console.error(error);process.exit(1);});

// 09/12/2026: com login válido salvo, o app entra na hora e o serviço de login (pesado no celular) carrega depois.
(async()=>{
  const assert=require('node:assert/strict');const fs=require('node:fs');const vm=require('node:vm');
  const source=fs.readFileSync(require('node:path').resolve(__dirname,'..','js/app-auth.js'),'utf8');
  function run(expiresInSeconds){
    const store=new Map([['sc_public_auth_config_v1',JSON.stringify({enabled:true,provider:'supabase',supabaseUrl:'https://abc.supabase.co',supabaseAnonKey:'anon'})]]);
    const session={access_token:'tok',refresh_token:'r',expires_at:Math.floor(Date.now()/1000)+expiresInSeconds,user:{id:'thiago',email:'t@x.com',user_metadata:{full_name:'Thiago'}}};
    store.set('sb-abc-auth-token',JSON.stringify(session));
    const idle=[];let created=0;
    const w={navigator:{onLine:true},location:{href:'https://roudy.test/'},console:{error(){}},history:{replaceState(){}},
      setTimeout,clearTimeout,addEventListener(){},requestIdleCallback:fn=>idle.push(fn),
      localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k),key:i=>[...store.keys()][i]??null,get length(){return store.size;}},
      apiConfig:{authEndpoint:s=>'https://api.test/api/auth'+s},fetch:async()=>({ok:true,json:async()=>({enabled:true,provider:'supabase',supabaseUrl:'https://abc.supabase.co',supabaseAnonKey:'anon'})}),
      supabase:{createClient:()=>{created++;return {auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),getSession:async()=>({data:{session},error:null})}};}}};
    const ctx=vm.createContext({window:w,URL,Promise,Error,Set,Map,JSON,document:{title:'ROUDY',head:{appendChild(){}},createElement:()=>({})},setTimeout,clearTimeout});
    vm.runInContext(source,ctx);return {w,idle,created:()=>created};
  }
  const fresh=run(3600);
  const state=await fresh.w.appAuth.initialize();
  assert.equal(state.authenticated,true,'entra na hora com a sessão salva');
  assert.equal(fresh.w.appAuth.getAccessToken(),'tok');
  assert.equal(fresh.created(),0,'serviço de login ainda não carregado');
  assert.equal(fresh.idle.length,1,'carrega quando a tela estiver livre');
  fresh.idle[0]();await new Promise(r=>setTimeout(r,20));
  assert.equal(fresh.created(),1,'serviço de login carregado depois');
  assert.equal(fresh.w.appAuth.getState().user.id,'thiago','continua a mesma conta');
  const expiring=run(60);
  await expiring.w.appAuth.initialize();
  assert.equal(expiring.created(),1,'login perto de vencer: carrega e renova na hora');
  console.log('auth-login-recovery: login salvo entra na hora, serviço de login depois OK');
})().catch(error=>{console.error(error);process.exit(1);});
