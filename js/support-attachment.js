/* Optional screenshot. Blob URLs live only while this form is open; no localStorage. */
(function(global){
  'use strict';
  function create(form){
    const host=document.createElement('section');host.className='support-attachment';
    host.innerHTML='<label class="support-attachment-trigger" for="bug-image"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8" cy="8" r="1.5"/><path d="m4 17 5-5 4 4 3-3 5 5"/></svg><span>Anexar print <small>(opcional)</small></span></label><input type="file" id="bug-image" accept="image/png,image/jpeg" aria-describedby="bug-image-hint bug-image-status"><p id="bug-image-hint">Adicione um print para mostrar o problema. Antes de enviar, confira se ele não mostra informações pessoais.</p><div class="support-attachment-preview" hidden><img alt="Prévia do print que será enviado ao suporte"><div><span class="support-attachment-size"></span><button type="button">Remover imagem</button></div></div><p id="bug-image-status" role="status" aria-live="polite"></p>';
    form.querySelector('.bug-report-privacy').before(host);
    const input=host.querySelector('input'),preview=host.querySelector('.support-attachment-preview'),image=host.querySelector('img'),status=host.querySelector('[role=status]'),remove=host.querySelector('button');
    let blob=null,identity='',url='',sequence=0,processing=false,locked=false;
    function clear(resetInput=true){++sequence;blob=null;identity='';if(url)URL.revokeObjectURL(url);url='';image.removeAttribute('src');preview.hidden=true;if(resetInput)input.value='';processing=false;}
    input.addEventListener('change',async()=>{
      const file=input.files[0];if(!file)return;clear(false);status.textContent='';
      const turn=sequence;processing=true;status.textContent='Preparando imagem…';
      try{
        // Load image processing only after file selection, not when opening the picker.
        if(!global.supportAttachmentProcessing)await global.roudyLoadScript("js/support-attachment-processing.js?v=1","Não foi possível preparar a imagem.");
        if(turn!==sequence||!form.isConnected)return;
        const result=await global.supportAttachmentProcessing.compress(file);if(turn!==sequence||!form.isConnected)return;
        blob=result;identity=crypto.randomUUID();url=URL.createObjectURL(blob);image.src=url;preview.hidden=false;
        host.querySelector('.support-attachment-size').textContent='Print preparado · '+Math.ceil(blob.size/1024)+' KB';
        status.textContent='Confira se o texto do print está legível. Você pode remover a imagem e enviar somente o relato.';
      }catch(error){if(turn===sequence&&form.isConnected){input.value='';status.textContent=(error.name==='EncodingError'?'Não foi possível abrir esta imagem. Escolha outro print.':error.message)+' Você pode enviar somente o texto.';}}
      finally{if(turn===sequence)processing=false;}
    });
    remove.addEventListener('click',()=>{if(!locked){clear();status.textContent='Imagem removida. O texto foi mantido.';}});
    const observer=new MutationObserver(()=>{if(!form.isConnected){clear();observer.disconnect();}});
    observer.observe(document.body,{childList:true,subtree:true});
    return {get blob(){return blob;},get identity(){return identity;},get processing(){return processing;},lock(value){locked=value;input.disabled=remove.disabled=value;host.classList.toggle('is-locked',value);}};
  }
  global.supportAttachment=Object.freeze({create});
})(window);
