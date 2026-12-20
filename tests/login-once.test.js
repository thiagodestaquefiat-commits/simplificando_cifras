const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const auth=fs.readFileSync('js/app-auth.js','utf8');
// Login só uma vez: quem já entrou continua entrando, mesmo sem a configuração pública em cache e com o servidor lento ou fora do ar.
function makeContext(entries,fetchImpl){
  const map=new Map(entries);
  const ctx={window:null,URL,console:{...console,error(){}},navigator:{onLine:true},location:{href:'http://localhost/'},
    // Só a nova tentativa em segundo plano (45 s) é desligada; os prazos curtos seguem reais.
    setTimeout:(fn,ms)=>ms>=30000?0:setTimeout(fn,ms),clearTimeout,
    apiConfig:{authEndpoint:path=>'https://backend.test/auth'+path},fetch:fetchImpl,
    localStorage:{getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k),key:i=>[...map.keys()][i]??null,get length(){return map.size;}}};
  ctx.window=ctx;vm.runInNewContext(auth,ctx);return {ctx,map};
}
const savedSession=JSON.stringify({access_token:'token',expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'A',email:'a@example.test'}});
(async()=>{
  // 1) Sem configuração em cache e o servidor falha: a sessão salva mantém a pessoa logada.
  let {ctx,map}=makeContext([['sb-project-auth-token',savedSession]],()=>Promise.reject(new Error('servidor dormindo')));
  let state=await ctx.appAuth.initialize();
  assert.equal(state.authenticated,true,'sessão salva vale mesmo sem a configuração de login');
  assert.equal(state.user.id,'A');
  assert.equal(state.error,null,'sem erro de login para quem já está logado');
  // 2) Sair apaga a sessão salva, mesmo restaurada sem configuração, e ela não volta na próxima abertura.
  await ctx.appAuth.signOut();
  assert.equal(ctx.appAuth.getState().authenticated,false);
  assert.equal([...map.keys()].some(k=>/^sb-.+-auth-token$/.test(k)),false,'a sessão saiu do aparelho');
  ({ctx}=makeContext([...map],()=>Promise.reject(new Error('servidor dormindo'))));
  assert.equal((await ctx.appAuth.initialize()).authenticated,false,'depois de sair, o login volta a ser pedido');
  // 3) Sem sessão salva e sem servidor, o login continua sendo pedido (primeira vez).
  ({ctx}=makeContext([],()=>Promise.reject(new Error('servidor dormindo'))));
  state=await ctx.appAuth.initialize();
  assert.equal(state.authenticated,false);
  // 4) Sem internet e sem configuração em cache, a sessão salva também vale.
  ({ctx}=makeContext([['sb-project-auth-token',savedSession]],()=>Promise.reject(new Error('sem rede'))));
  ctx.navigator.onLine=false;
  assert.equal((await ctx.appAuth.initialize()).authenticated,true);
  console.log('login-once.test.js: OK (sessão salva sem configuração, sair limpa, primeira vez pede login)');
})().catch(error=>{console.error(error);process.exitCode=1;});
