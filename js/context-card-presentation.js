(function(global){
  'use strict';
  const positive=value=>Number.isInteger(value)&&value>0;
  const key=value=>typeof value==='string'&&/^[A-G](?:#|b)?(?:m|maj|min)?$/.test(value.trim())?value.trim():null;
  function present(model){
    const action=model.contextAction,e=action?.evidence;
    if(!e||e.evidenceIncomplete)return model;
    if(action.actionType==='REVIEW_CHANGED_SONG'){
      const change=(Array.isArray(e.relevantChanges)?e.relevantChanges:[]).find(c=>(c.type||c.changeType)==='KEY_CHANGED');
      const before=key(change?.before),after=key(change?.after);
      if(before&&after&&before!==after)return {...model,visual:{kind:'key',before,after},title:'Mudança de tom.',description:model.title+(model.description?' '+model.description:'')};
    }
    if(positive(e.changedCount)&&['NEEDS_REVIEW','CHANGED_AFTER_REVIEW','IN_PROGRESS','NOT_STARTED'].includes(e.preparationState))return {...model,visual:{kind:'count',value:e.changedCount},title:e.changedCount===1?'música para revisar.':'músicas para revisar.',description:model.title+(model.description?' '+model.description:'')};
    if(action.actionType==='CHECK_EVENT_CHANGES'&&positive(e.changeCount))return {...model,visual:{kind:'editorial'},title:'Mudança de planos.',description:model.title+(model.description?' '+model.description:'')};
    return model;
  }
  global.contextCardPresentation=Object.freeze({present});
})(window);
