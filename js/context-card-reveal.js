(function(global){
  'use strict';
  const seen=new Set(),running=new WeakMap();
  function claim(action,owner,history=[]){
    if(!action?.fingerprint)return null;
    const id=JSON.stringify([String(owner||'guest'),String(action.fingerprint)]);
    if(seen.has(id)||history.some(record=>record.fingerprint===action.fingerprint&&(record.firstPresentedAt||record.presentedAt||record.openedAt)))return null;
    seen.add(id);
    return {important:['REVIEW_CHANGED_SONG','CHECK_EVENT_CHANGES'].includes(action.actionType)};
  }
  function reveal(card,action,owner,history){
    if(!card||typeof card.animate!=='function')return;
    const novelty=claim(action,owner,history);if(!novelty)return;
    running.get(card)?.forEach(animation=>animation.cancel());
    const reduced=global.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const copy=card.querySelector('.playlist-ai-copy');
    if(!copy)return;
    const animations=[];
    if(reduced){animations.push(copy.animate([{opacity:.72},{opacity:1}],{duration:300,easing:'ease-out'}));}
    else{
      let light=card.querySelector('.roudy-context-reveal-light');
      if(!light){light=global.document.createElement('span');light.className='roudy-context-reveal-light';light.setAttribute('aria-hidden','true');card.appendChild(light);}
      animations.push(light.animate([
        {opacity:0,transform:'translate3d(-12%,0,0)'},
        {opacity:novelty.important?.34:.24,transform:'translate3d(0,0,0)',offset:.38},
        {opacity:0,transform:'translate3d(14%,0,0)'}
      ],{duration:1200,easing:'cubic-bezier(.22,.61,.36,1)'}));
      animations.push(copy.animate([{opacity:.78},{opacity:1,offset:.5},{opacity:1}],{duration:1200,easing:'ease-out'}));
    }
    running.set(card,animations);
    Promise.all(animations.map(animation=>animation.finished.catch(()=>{}))).then(()=>{if(running.get(card)===animations)running.delete(card);});
  }
  global.contextCardReveal=Object.freeze({claim,reveal});
})(window);
