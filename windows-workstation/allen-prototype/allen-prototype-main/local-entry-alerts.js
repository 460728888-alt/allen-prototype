// The local server and the authenticated private HTTPS proxy supply this route.
if (!document.body.hasAttribute('data-trade-home') &&
    (location.origin === 'http://127.0.0.1:8765' || (location.protocol==='https:' && location.hostname.endsWith('.ts.net')))) {
  const panel=document.createElement('aside');
  panel.setAttribute('role','alert');
  panel.setAttribute('aria-label','入场条件提醒');
  panel.style.cssText='position:fixed;bottom:16px;right:12px;z-index:9999;max-width:min(390px,calc(100vw - 24px));max-height:45vh;overflow:auto;box-sizing:border-box;background:white;color:#173846;border:2px solid #15716b;border-radius:10px;padding:16px;box-shadow:0 3px 18px #0002';
  const store='allen.entry-alerts.dismissed.v1';
  let dismissed=[];
  try {const saved=JSON.parse(sessionStorage.getItem(store)||'[]'); if(Array.isArray(saved)) dismissed=saved.slice(-128);} catch {}
  let timer,expiry,busy=false,visible='';
  function clear() {visible='';panel.remove();clearTimeout(expiry);}
  function show(events) {
    const rows=events.filter(e=>!dismissed.includes(e.key) && Date.now()<e.expires);
    clearTimeout(expiry);
    if (!rows.length) {clear();return;}
    expiry=setTimeout(()=>show(rows),Math.max(1,Math.min(...rows.map(e=>e.expires))-Date.now()+1));
    const signature=JSON.stringify(rows.map(e=>[e.key,e.body]));
    if (signature===visible) return;
    visible=signature;
    panel.replaceChildren();
    for (const row of rows) {
      const title=document.createElement('strong'), detail=document.createElement('p');
      title.textContent=row.title;detail.textContent=row.body;panel.append(title,detail);
    }
    const done=document.createElement('button');done.type='button';done.textContent='知道了';
    done.onclick=()=>{
      dismissed=[...new Set([...dismissed,...rows.map(e=>e.key)])].slice(-128);
      try {sessionStorage.setItem(store,JSON.stringify(dismissed));} catch {}
      clear();
    };
    panel.append(done);
    if (!panel.isConnected) document.body.append(panel);
  }
  async function poll() {
    clearTimeout(timer);
    if (busy || document.hidden) return;
    busy=true;
    let delay=5000;
    try {
      const response=await fetch('/workstation/entry-alerts',{cache:'no-store',signal:AbortSignal.timeout(5000)});
      if (!response.ok) throw Error('Entry monitor unavailable');
      const state=await response.json();
      if (document.hidden) clear(); else show(state.events);
      if (state.phase==='closed') delay=30000;
    } catch {clear();}
    finally {busy=false;if (!document.hidden) timer=setTimeout(poll,delay);}
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden){clearTimeout(timer);clear();}else void poll();});
  void poll();
}
