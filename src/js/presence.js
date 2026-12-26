// Show presence for connected, visible signed-in browsers.
let channel=null,activeUser=null,subscribed=false,online=new Set(),observer=null;
function paint(root=document){
  const update=el=>{el.hidden=!online.has(el.dataset.onlineUser);};
  if(root.nodeType===1&&root.matches("[data-online-user]"))update(root);
  root.querySelectorAll?.("[data-online-user]").forEach(update);
}
export function startPresence(client,user){
  if(!client||channel)return;
  activeUser=user?.id||null;
  const key=activeUser||("viewer-"+crypto.randomUUID());
  channel=client.channel("terralens-online",{config:{presence:{key}}});
  const sync=()=>{
    online=new Set(Object.values(channel.presenceState()).flat().map(p=>p.user_id).filter(Boolean));
    paint();
  };
  const publish=()=>{
    if(!subscribed||!activeUser)return;
    if(document.hidden)channel.untrack().catch(()=>{});
    else channel.track({user_id:activeUser}).catch(()=>{});
  };
  channel.on("presence",{event:"sync"},sync).subscribe(status=>{
    subscribed=status==="SUBSCRIBED";
    if(subscribed)publish();
    else{online.clear();paint();}
  });
  document.addEventListener("visibilitychange",publish);
  window.addEventListener("pagehide",()=>{if(subscribed&&activeUser)channel.untrack().catch(()=>{});});
  window.addEventListener("pageshow",publish);
  observer=new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes)if(node.nodeType===1)paint(node);});
  observer.observe(document.documentElement,{childList:true,subtree:true});
  paint();
}
