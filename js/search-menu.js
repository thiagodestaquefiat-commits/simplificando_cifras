(function(global){
  'use strict';
  const el=id=>document.getElementById(id),normalize=value=>String(value||'').trim().toLocaleLowerCase('pt-BR');
  let timer=0,returnScroll=0,headerFrame=0,requestId=0,controller=null,searchService=null,closeTimer=0,openFrame=0;
  const service=()=>searchService||(searchService=global.songSearch.create(global.searchLibraryBridge));
  function songs(){return Array.isArray(global.musicas)?global.musicas:(typeof musicas!=='undefined'&&Array.isArray(musicas)?musicas:[])}
  function recentSongs(){const profile=typeof global.accountProfile==='function'?global.accountProfile():global.appCurrentUser||{},userId=String(profile.id||'local'),stored=global.storage?.get?.('sc_recent_opened_songs_v1',{}),entries=stored&&typeof stored==='object'&&!Array.isArray(stored)&&Array.isArray(stored[userId])?stored[userId]:[],legacy=global.storage?.get?.('sc_home_last_opened_song_v1',null),ordered=entries.length?entries:legacy?[legacy]:[],seen=new Set();return ordered.map(entry=>songs().find(song=>String(song.id)===String(entry?.songId))).filter(song=>{if(!song||seen.has(String(song.id)))return false;seen.add(String(song.id));return true}).slice(0,5)}
  function icon(){return '<svg viewBox="0 0 402 327" aria-hidden="true"><path style="fill:currentColor;stroke:none" d="M 139 71 C 135 72 132 76 132 82 L 132 224 C 132 231 123 233 113 236 C 89 241 70 253 69 271 C 67 290 81 304 99 305 C 119 307 138 294 145 276 C 148 269 149 264 149 256 L 149 140 C 149 133 152 132 158 130 L 260 110 C 264 109 266 112 266 117 L 266 194 C 266 201 264 205 255 207 C 224 211 203 226 202 245 C 200 264 214 278 237 278 C 259 278 277 261 281 241 C 282 236 282 230 282 223 L 282 50 C 282 44 278 42 272 43 Z"/></svg>'}
  function nextEvent(){const now=new Date(),values=Array.isArray(global.setlists)?global.setlists:(typeof setlists!=='undefined'?setlists:[]);return values.filter(item=>item?.date).map(item=>({item,date:new Date(`${item.date}T${item.time||'23:59'}`)})).filter(value=>Number.isFinite(value.date.getTime())&&value.date>=now).sort((a,b)=>a.date-b.date)[0]?.item||null}
  function renderIdentity(){const target=el('roudy-search-avatar');if(!target)return;const profile=typeof global.accountProfile==='function'?global.accountProfile():global.appCurrentUser||{};target.className='roudy-search-avatar'+(profile.avatarUrl?' has-image':` roudy-avatar-fallback ${global.eventAvatarPaletteClass?.(profile.id||profile.name)||''}`);target.innerHTML=profile.avatarUrl?`<img src="${global.eventEsc(profile.avatarUrl)}" alt="">`:global.eventEsc(global.eventInitials?.(profile.name)||String(profile.name||'R').slice(0,1).toUpperCase())}
  const cardEventDate=new Intl.DateTimeFormat('pt-BR',{day:'numeric',month:'short'});
  let cardPlaylistsReady=false;
  const countLabel=(count,singular,plural)=>`${count} ${count===1?singular:plural}`;
  function renderCardMeta(){
    if(el('roudy-search')?.hidden)return;
    const auth=typeof currentAuthState!=='undefined'?currentAuthState:null;
    const accountId=auth?.authenticated?String(auth.user?.id||''):'';
    const sync=typeof librarySync!=='undefined'?librarySync.getStatus():null;
    const owner=global.homePlaylists?.ownerId;
    const linking=Boolean(accountId&&typeof authLinking!=='undefined'&&authLinking);
    const libraryLoading=Boolean(accountId&&(sync?.phase==='syncing'||sync?.phase==='unauthenticated'));
    const unavailable='Dados indisponíveis';
    const loading='Carregando…';
    const library=songs();
    const medleys=library.filter(song=>normalize(song.artist)==='medley');
    const playlists=owner&&cardPlaylistsReady?global.userPlaylists?.list?.(owner):null;
    const created=playlists?.filter(playlist=>!playlist.sharedFrom&&(!playlist.collaboration||
      playlist.collaboration.members?.some(member=>String(member.id)===accountId&&member.role==='owner')));
    const libraryLabel=(count,singular,plural)=>count||(!libraryLoading&&sync?.phase!=='error')
      ?countLabel(count,singular,plural):libraryLoading?loading:unavailable;
    const eventReady=typeof searchEventListAvailable!=='undefined'&&searchEventListAvailable;
    const event=(!accountId||eventReady||!linking)?nextEvent():null;
    let eventLabel='Nenhum próxima escala';
    if(event){
      const shortDate=cardEventDate.format(new Date(`${event.date}T12:00:00`)).replace(' de ',' ');
      const [hour,minute]=String(event.time||'').split(':');
      eventLabel=`Próximo: ${shortDate}${hour&&minute?` · ${Number(hour)}h${minute==='00'?'':minute}`:''}`;
    }else if(accountId&&!eventReady){
      eventLabel=linking?loading:unavailable;
    }
    const labels={
      music:libraryLabel(library.length,'música','músicas'),
      playlists:linking&&!created?.length?loading:created?countLabel(created.length,'playlist','playlists'):cardPlaylistsReady?unavailable:loading,
      medley:libraryLabel(medleys.length,'medley','medleys'),
      events:eventLabel
    };
    const medleyHint=el('roudy-search-medley-hint');
    if(medleyHint)medleyHint.textContent='Monte e edite sequências';
    for(const [key,label] of Object.entries(labels)){
      const target=el(`roudy-search-${key}-meta`);
      if(target&&target.textContent!==label)target.textContent=label;
    }
  }
  // This rail intentionally contains songs only. Until the product has reliable
  // community-save signals, it prioritizes the next repertoire and then other
  // available songs without presenting either source as a popularity claim.
  function recommendations(recent){
    const seen=new Set(recent.map(song=>String(song.id))),items=[],library=songs(),byId=new Map(library.map(song=>[String(song.id),song])),event=nextEvent();
    if(event)for(const entry of event.repertoire||[]){
      const id=String(entry.songId);if(seen.has(id))continue;
      const local=byId.get(id),song=local||global.eventSongSource?.(event,entry);
      if(!song)continue;
      seen.add(id);items.push(local||{...song,searchEventId:event.id,searchEventItemId:entry.id});
      if(items.length===6)return items;
    }
    for(const song of library){
      if(items.length>=6)break;
      if(!seen.has(String(song.id))){seen.add(String(song.id));items.push(song);}
    }
    return items;
  }
  function applyCoverLight(light, image) {
    if (!light?.isConnected) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 24;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, 24, 24);
      const pixels = ctx.getImageData(0, 0, 24, 24).data;
      const totals = [0, 0, 0];
      let sampleWeight = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3] / 255;
        for (let channel = 0; channel < 3; channel++) {
          totals[channel] += pixels[i + channel] * alpha;
        }
        sampleWeight += alpha;
      }
      if (sampleWeight) {
        const average = totals.map(total => total / sampleWeight);
        const brightness = Math.min(1, 160 / Math.max(...average));
        const color = average.map(channel => Math.round(channel * brightness));
        light.style.setProperty('--cover-light', `rgb(${color.join(', ')})`);
        light.classList.add('has-color');
      }
    } catch {
      if (!image.crossOrigin && light.isConnected) {
        const readable = new Image();
        readable.crossOrigin = 'anonymous';
        readable.onload = () => applyCoverLight(light, readable);
        readable.src = image.currentSrc || image.src;
      }
    }
  }

  function renderForYou(recent){
    const target=el('roudy-search-for-you');
    const items=recommendations(recent);
    if(!target)return;
    target.hidden=!items.length;
    if(!items.length)return;
    const cards=items.map(song=>{
      const art=global.roudyListLoading?.artwork(song,{frameClass:'roudy-search-for-you-art'})||icon();
      const cover=global.songArtwork?.resolveReal?.(song);
      const light=cover
        ? `<span class="roudy-search-cover-light" aria-hidden="true"><img src="${global.eventEsc(cover)}" alt="" loading="lazy" decoding="async"></span>`
        : '';
      const title=global.eventEsc(song.title);
      const artist=global.eventEsc(song.artist||'Artista não informado');
      const eventData=song.searchEventId!=null?` data-search-event="${global.eventEsc(song.searchEventId)}" data-search-event-item="${global.eventEsc(song.searchEventItemId)}"`:'';
      return `<button type="button" class="roudy-search-for-you-card" data-search-song="${global.eventEsc(song.id)}"${eventData}>
        <span class="roudy-search-for-you-cover">${art}${light}</span>
        <strong>${title}</strong>
        <small>${artist}</small>
      </button>`;
    }).join('');
    target.innerHTML=`<div class="roudy-search-for-you-heading"><h2 class="roudy-search-section-title">Feito para você</h2></div>
      <div class="roudy-search-for-you-rail">${cards}</div>`;
    for (const light of target.querySelectorAll('.roudy-search-cover-light')) {
      const image = light.querySelector('img');
      if (image.complete && image.naturalWidth) applyCoverLight(light, image);
      else image.addEventListener('load', () => applyCoverLight(light, image), {once:true});
    }
  }
  function renderLanding(){renderIdentity();renderCardMeta();const target=el('roudy-search-resume'),recent=recentSongs();if(!target)return;target.hidden=!recent.length;if(recent.length){target.innerHTML=`<h2 class="roudy-search-section-title">Continue de onde parou</h2>${recent.map(song=>{const art=global.roudyListLoading?.artwork(song,{frameClass:'roudy-search-resume-art'})||icon();return `<button type="button" class="roudy-search-resume" data-search-song="${global.eventEsc(song.id)}"><span class="roudy-search-resume-icon">${art}</span><span class="roudy-search-resume-copy"><strong>${global.eventEsc(song.title)}</strong><small>${global.eventEsc(song.artist||'Artista não informado')}</small></span><span class="roudy-search-resume-go" aria-hidden="true">›</span></button>`}).join('')}`}renderForYou(recent)}
  function updateHeaderCompact(){headerFrame=0;const root=el('roudy-search'),scroller=root?.querySelector('.roudy-search-scroll');if(!root||!scroller)return;const active=root.classList.contains('is-active'),progress=active?1:Math.min(1,Math.max(0,scroller.scrollTop/82));root.style.setProperty('--roudy-search-header-progress',progress.toFixed(3));root.classList.toggle('is-header-compact',root.classList.contains('is-open')&&!active&&progress>0)}
  function scheduleHeaderCompact(){if(!headerFrame)headerFrame=requestAnimationFrame(updateHeaderCompact)}
  function setActive(active,{focus=false}={}){const root=el('roudy-search');if(!root)return;root.classList.toggle('is-active',active);el('roudy-search-landing').hidden=active;el('roudy-search-active').hidden=!active;scheduleHeaderCompact();if(active){renderResults();if(focus)requestAnimationFrame(()=>el('roudy-search-input')?.focus({preventScroll:true}))}}
  function expandHeaderSearch(){const root=el('roudy-search'),scroller=root?.querySelector('.roudy-search-scroll');if(!root)return;root.classList.remove('is-header-compact');scroller?.scrollTo({top:0,behavior:'smooth'});requestAnimationFrame(()=>el('roudy-search-input')?.focus({preventScroll:true}))}
  function captureSongReturn(){
    const root=el('roudy-search');
    if(!root||root.hidden)return null;
    return {active:root.classList.contains('is-active'),query:el('roudy-search-input').value,top:root.querySelector('.roudy-search-scroll')?.scrollTop||0,returnScroll};
  }
  function open(state){
    const root=el('roudy-search');if(!root)return;
    clearTimeout(closeTimer);cancelAnimationFrame(openFrame);returnScroll=state?.returnScroll??window.scrollY;
    global.setPlaylistSearchMode?.(true);root.hidden=false;
    document.body.dataset.searchOpen='';document.documentElement.classList.add('roudy-search-open');
    const active=Boolean(state?.active);
    el('roudy-search-input').value=state?.query||'';
    if(!active)renderLanding();
    // Ao voltar da música, reutiliza os resultados sem consultar o servidor nem abrir o teclado.
    root.classList.toggle('is-active',active);el('roudy-search-landing').hidden=active;el('roudy-search-active').hidden=!active;
    openFrame=requestAnimationFrame(()=>{openFrame=0;root.classList.add('is-open');root.querySelector('.roudy-search-scroll')?.scrollTo({top:state?.top||0,behavior:'instant'});scheduleHeaderCompact()});
    updateClear();
  }
  function close({immediate=false,restoreTab=true}={}){
    const root=el('roudy-search');if(!root)return;
    clearTimeout(closeTimer);cancelAnimationFrame(openFrame);clearTimeout(timer);requestId++;controller?.abort();
    if(el('roudy-search-results')?.hasAttribute('aria-busy')){el('roudy-search-results').removeAttribute('aria-busy');feedback('');}
    global.schedulePlaylistOnlineSearch?.('');global.setPlaylistSearchMode?.(false);el('roudy-search-input')?.blur();
    root.classList.remove('is-open','is-active','is-header-compact');document.body.removeAttribute('data-search-open');document.documentElement.classList.remove('roudy-search-open');
    const finish=()=>{root.hidden=true;window.scrollTo(0,returnScroll);if(restoreTab)global.restorePrimarySearchTab?.()};
    if(immediate)finish();else closeTimer=setTimeout(finish,220);
  }
  function activate(){if(!el('roudy-search')?.classList.contains('is-active'))setActive(true,{focus:true})}
  function cancel(){clearTimeout(timer);requestId++;controller?.abort();el('roudy-search-input').value='';updateClear();el('roudy-search-input').blur();setActive(false)}
  function updateClear(){const input=el('roudy-search-input'),clear=el('roudy-search-clear');if(clear)clear.hidden=!input?.value;const voice=el('roudy-search-voice');if(voice)voice.hidden=!(global.SpeechRecognition||global.webkitSpeechRecognition)}
  function setFilter(){renderResults()}
  function moreIcon(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>'}
  const searchIcon=()=>'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></svg>';
  function feedback(message){el('roudy-search-feedback').textContent=message}
  function renderSongs(items,query){
    const target=el('roudy-search-results');target.replaceChildren();
    const suggestions=el('roudy-search-suggestions');suggestions.replaceChildren();
    if(query)service().suggestions(items,query).forEach(value=>{
      const button=document.createElement('button');button.type='button';button.className='roudy-search-suggestion';
      button.innerHTML=searchIcon()+'<span></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6H6v12M6 6l13 13"/></svg>';
      const label=value.replace(' — ',' ');button.querySelector('span').textContent=label;button.setAttribute('aria-label','Pesquisar '+label);
      button.onclick=()=>{el('roudy-search-input').value=value;renderResults();el('roudy-search-input').focus({preventScroll:true})};suggestions.append(button);
    });
    const appendRows=(start,end,marker)=>items.slice(start,end).forEach(item=>{
      const row=document.createElement('div');row.className='roudy-search-song-row';
      const open=document.createElement('button');open.type='button';open.className='roudy-search-song-open';
      open.innerHTML='<span class="roudy-search-song-art">'+(global.roudyListLoading?.artwork(item)||icon())+'</span><span class="roudy-search-song-copy"><strong></strong><small></small></span>';
      open.querySelector('strong').textContent=item.title;open.querySelector('small').textContent=item.artist||'Artista não informado';
      open.onclick=async()=>{global.savePlaylistSearch?.(el('roudy-search-input')?.value||'');open.disabled=true;try{await service().open(item)}catch(_){feedback('Não foi possível abrir esta música. Tente novamente.')}finally{open.disabled=false}};
      const add=document.createElement('button');add.type='button';add.className='roudy-search-save';
      // Três pontos aparecem assim que a música entra na biblioteca (tique azul), sem nova busca.
      const more=global.openSongOptions?document.createElement('button'):null;
      if(more){more.type='button';more.className='roudy-search-local-more';more.setAttribute('aria-label','Opções de '+item.title);more.innerHTML=moreIcon();more.onclick=()=>{const song=service().song(item);if(song)global.openSongOptions(song.id,more)}}
      const paint=()=>{const state=service().state(item);if(more)more.hidden=!(service().song(item)&&(item.kind==='local'||state==='saved'));add.dataset.state=state;add.disabled=false;add.setAttribute('aria-label',state==='saved'?'Remover '+item.title+' da biblioteca':state==='pending'?'Confirmar '+item.title+' na conta':'Adicionar '+item.title+' à biblioteca');add.innerHTML=state==='saved'?'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m7 12 3 3 7-7"/></svg>':state==='pending'?'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>':'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v10M7 12h10"/></svg>'};paint();
      add.onclick=async()=>{
        if(add.dataset.state==='saved'){
          if(service().remove(item))paint();
          return;
        }
        const owner=global.searchLibraryBridge.owner();add.disabled=true;add.setAttribute('aria-busy','true');add.classList.add('is-saving');try{await service().add(item);if(owner===global.searchLibraryBridge.owner())feedback('Música salva na sua biblioteca.')}catch(error){if(owner===global.searchLibraryBridge.owner())feedback(error.message||'Não foi possível salvar. Tente novamente.')}finally{add.removeAttribute('aria-busy');add.classList.remove('is-saving');paint()}};
      row.append(open,add);
      if(more)row.append(more);
      if(marker)marker.before(row);else target.append(row);
    });
    if(global.roudyProgressiveList)global.roudyProgressiveList.render(target,items.length,appendRows,{root:el('roudy-search')?.querySelector('.roudy-search-scroll'),key:JSON.stringify([global.searchLibraryBridge.owner(),query])});
    else appendRows(0,items.length,null);
  }
  async function renderResults(){
    const input=el('roudy-search-input'),target=el('roudy-search-results');if(!input||!target)return;
    const query=input.value.trim(),id=++requestId;controller?.abort();controller=new AbortController();updateClear();feedback('');
    const normalizedQuery=query&&global.songSearch.normalize(query);
    const local=songs().filter(song=>!query||global.songSearch.normalize(song.title+' '+song.artist).includes(normalizedQuery)).map(song=>({...song,kind:'local'}));
    renderSongs(local,query);
    if(!query){feedback(local.length?'':'Busque uma música ou artista.');return}
    if(query.length<3){feedback(local.length?'':'Digite pelo menos 3 letras para pesquisar.');return}
    feedback('Buscando músicas…');target.setAttribute('aria-busy','true');
    // A biblioteca do aparelho aparece na hora; o servidor só é consultado quando a pessoa para de digitar.
    await new Promise(resolve=>setTimeout(resolve,320));if(id!==requestId)return;
    try{const result=await service().search(query,controller.signal,items=>{if(id===requestId){renderSongs(items,query);feedback('Buscando mais opções…')}});if(id!==requestId||result.stale)return;renderSongs(result.items,query);feedback(result.needsLogin?'Entre na sua conta para continuar a busca.':result.failed?(result.items.length?'Uma das fontes não respondeu; pode haver mais opções.':'A busca não respondeu. Confira sua conexão e tente de novo.'):result.items.length?'': 'Nenhuma música encontrada. Tente outro nome ou artista.');}
    catch(_){if(id===requestId)feedback('Não foi possível pesquisar agora. Confira sua conexão e tente novamente.')}
    finally{if(id===requestId)target.removeAttribute('aria-busy')}
  }
  function input(){clearTimeout(timer);requestId++;controller?.abort();updateClear();timer=setTimeout(renderResults,180)}
  function clear(){const input=el('roudy-search-input');if(!input)return;input.value='';renderResults();input.focus({preventScroll:true})}
  function shortcut(value){if(value==='music'){activate();return}close();setTimeout(()=>{if(value==='events')global.switchTab('setlists');else if(value==='medley')global.switchTab('medley');else{global.switchTab('musicas');global.homePlaylists?.setView('home')}},230)}
  document.addEventListener('click',event=>{const menu=event.target.closest('[data-search-song-menu]');if(menu){global.openSongOptions?.(menu.dataset.searchSongMenu,menu);return}const song=event.target.closest('[data-search-song]');if(song){const {searchSong,searchEvent,searchEventItem}=song.dataset;global.savePlaylistSearch?.(el('roudy-search-input')?.value||'');if(!global.openDetailFromSearch(searchSong,searchEvent?{eventId:searchEvent,itemId:searchEventItem}:null))global.showToast?.('Esta música não está disponível neste dispositivo.');return}const query=event.target.closest('[data-search-query]');if(query){el('roudy-search-input').value=query.dataset.searchQuery;renderResults();el('roudy-search-input').focus({preventScroll:true})}});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&el('roudy-search')?.classList.contains('is-open')){event.preventDefault();close()}});
  el('roudy-search')?.querySelector('.roudy-search-scroll')?.addEventListener('scroll',scheduleHeaderCompact,{passive:true});
  function resetAccount(){requestId++;controller?.abort();searchService=null;el('roudy-search-results')?.replaceChildren();el('roudy-search-suggestions')?.replaceChildren();if(el('roudy-search')?.classList.contains('is-open'))close()}
  global.roudySearchMenu=Object.freeze({open,close,captureSongReturn,activate,cancel,setFilter,input,clear,shortcut,expandHeaderSearch,resetAccount,refreshCards:renderCardMeta});
  global.userPlaylists?.subscribe?.(renderCardMeta);
  global.userPlaylists?.ready.then(()=>{cardPlaylistsReady=true;renderCardMeta()});
})(window);
