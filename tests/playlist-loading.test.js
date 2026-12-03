const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('js/home-playlists.js','utf8');
let ready, rendered=0;
const ctx={Promise,global:{userPlaylists:{ready:new Promise(resolve=>ready=resolve)},storage:{ready:Promise.resolve()}},owner:()=> 'account-a',setView:view=>ctx.view=view,renderPlaylist:()=>rendered++,view:'home',pendingPlaylistLoad:null,currentPlaylistId:null};
vm.createContext(ctx);
vm.runInContext(source.slice(source.indexOf('  async function open(id)'),source.indexOf('\n  function openLibrary()',source.indexOf('  async function open(id)'))),ctx);
(async()=>{
 const pending=ctx.open('one');assert.equal(ctx.view,'playlist');assert.equal(ctx.pendingPlaylistLoad.id,'one');assert.equal(rendered,0,'keeps loading until storage resolves');
 ready();await pending;assert.equal(ctx.pendingPlaylistLoad,null);assert.equal(rendered,1);
 let finish;ctx.global.userPlaylists.ready=new Promise(resolve=>finish=resolve);
 const first=ctx.open('first'),second=ctx.open('second');finish();await Promise.all([first,second]);assert.equal(ctx.currentPlaylistId,'second');assert.equal(rendered,2,'older request cannot replace the new playlist');
 let end;ctx.global.userPlaylists.ready=new Promise(resolve=>end=resolve);const leaving=ctx.open('leaving');ctx.view='home';end();await leaving;assert.equal(rendered,2,'does not reopen after navigating away');
 console.log('playlist-loading.test.js: OK');
})().catch(error=>{console.error(error);process.exitCode=1});
