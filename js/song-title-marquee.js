(function(global){
  'use strict';
  const title=global.document.getElementById('detail-title');if(!title)return;
  const reduced=global.matchMedia('(prefers-reduced-motion: reduce)');
  let animation=null,frame=0,last='',label=null,titleWidth=0,labelWidth=0,activeDistance=0;
  function stop(){animation?.cancel();animation=null;activeDistance=0;}
  function pauseIfNeeded(){
    if(global.document.hidden||title.matches(':hover,:focus'))animation?.pause();else animation?.play();
  }
  function update(){
    frame=0;
    const text=title.textContent||'';
    if(!label||title.querySelector('.roudy-marquee-label')!==label||text!==last){
      observer.disconnect();
      if(label)sizes?.unobserve(label);
      label=global.document.createElement('span');label.className='roudy-marquee-label';label.textContent=text;
      title.replaceChildren(label);title.title=text;last=text;labelWidth=0;stop();
      sizes?.observe(label);observer.observe(title,{childList:true,characterData:true,subtree:true});
    }
    // O observador entrega as medidas após o layout, sem ler scrollWidth logo depois de alterar o DOM.
    if(!sizes){titleWidth=title.clientWidth;labelWidth=label.scrollWidth;}
    const distance=Math.ceil(labelWidth-titleWidth),moving=distance>2&&titleWidth>0&&!reduced.matches;
    if(moving&&animation&&distance===activeDistance){pauseIfNeeded();return;}
    stop();title.classList.remove('has-marquee');title.removeAttribute('tabindex');
    if(moving){
      title.classList.add('has-marquee');title.tabIndex=0;
      const travel=Math.max(1.2,distance/28),pause=1.3,total=2*(travel+pause);
      const hold=pause/total,end=(pause+travel)/total,back=(2*pause+travel)/total;
      animation=label.animate([{transform:'translateX(0)',offset:0},{transform:'translateX(0)',offset:hold},{transform:`translateX(-${distance}px)`,offset:end},{transform:`translateX(-${distance}px)`,offset:back},{transform:'translateX(0)',offset:1}],{duration:total*1000,iterations:Infinity,easing:'linear'});
      activeDistance=distance;pauseIfNeeded();
    }
  }
  function schedule(){if(!frame)frame=global.requestAnimationFrame(update);}
  const observer=new MutationObserver(schedule);observer.observe(title,{childList:true,characterData:true,subtree:true});
  const sizes=typeof ResizeObserver==='function'?new ResizeObserver(entries=>{
    for(const entry of entries){if(entry.target===title)titleWidth=entry.contentRect.width;else if(entry.target===label)labelWidth=entry.contentRect.width;}
    schedule();
  }):null;
  sizes?.observe(title);
  reduced.addEventListener('change',schedule);
  title.addEventListener('mouseenter',()=>animation?.pause());title.addEventListener('mouseleave',()=>{if(!title.matches(':focus'))animation?.play()});
  title.addEventListener('focus',()=>animation?.pause());title.addEventListener('blur',()=>animation?.play());
  global.document.addEventListener('visibilitychange',()=>{if(global.document.hidden)animation?.pause();else schedule()});
  global.document.fonts?.ready.then(schedule);schedule();
})(window);
