(function(global){
  'use strict';
  const title=global.document.getElementById('detail-title');if(!title)return;
  const reduced=global.matchMedia('(prefers-reduced-motion: reduce)');
  let animation=null,frame=0,last='';
  function stop(){animation?.cancel();animation=null;}
  function update(){
    frame=0;observer.disconnect();
    const text=title.textContent||'';
    let label=title.querySelector('.roudy-marquee-label');
    if(!label||text!==last){title.replaceChildren();label=global.document.createElement('span');label.className='roudy-marquee-label';label.textContent=text;title.appendChild(label);last=text;}
    title.title=text;stop();title.classList.remove('has-marquee');title.removeAttribute('tabindex');
    const distance=Math.ceil(label.scrollWidth-title.clientWidth);
    if(distance>2&&title.clientWidth>0&&!reduced.matches){
      title.classList.add('has-marquee');title.tabIndex=0;
      const travel=Math.max(1.2,distance/28),pause=1.3,total=2*(travel+pause);
      const hold=pause/total,end=(pause+travel)/total,back=(2*pause+travel)/total;
      animation=label.animate([{transform:'translateX(0)',offset:0},{transform:'translateX(0)',offset:hold},{transform:`translateX(-${distance}px)`,offset:end},{transform:`translateX(-${distance}px)`,offset:back},{transform:'translateX(0)',offset:1}],{duration:total*1000,iterations:Infinity,easing:'linear'});
      if(global.document.hidden||title.matches(':hover,:focus'))animation.pause();
    }
    observer.observe(title,{childList:true,characterData:true,subtree:true});
  }
  function schedule(){if(!frame)frame=global.requestAnimationFrame(update);}
  const observer=new MutationObserver(schedule);observer.observe(title,{childList:true,characterData:true,subtree:true});
  new ResizeObserver(schedule).observe(title);
  reduced.addEventListener('change',schedule);
  title.addEventListener('mouseenter',()=>animation?.pause());title.addEventListener('mouseleave',()=>{if(!title.matches(':focus'))animation?.play()});
  title.addEventListener('focus',()=>animation?.pause());title.addEventListener('blur',()=>animation?.play());
  global.document.addEventListener('visibilitychange',()=>{if(global.document.hidden)animation?.pause();else schedule()});
  global.document.fonts?.ready.then(schedule);schedule();
})(window);
