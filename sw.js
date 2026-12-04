const C='swipepick-v12.1';
const VER='v12.1';
const ASSETS=['./','./index.html','./styles.css','./app.js?v=12.1','./manifest.json'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(ASSETS).catch(()=>{}))).then(()=>self.skipWaiting());});
self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('message',e=>{if(e.data&&e.data.type==='SKIP_WAITING')self.skipWaiting();});
self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET')return;
  let u;try{u=new URL(req.url);}catch(_){return;}
  const code=(req.mode==='navigate')||['document','script','style','worker'].includes(req.destination)||/app\.js/.test(u.pathname)||/index\.html/.test(u.pathname)||/styles\.css/.test(u.pathname)||/sw\.js/.test(u.pathname);
  if(code){
    e.respondWith(fetch(req).then(res=>{const c=res.clone();caches.open(C).then(s=>s.put(req,c)).catch(()=>{});return res;}).catch(()=>caches.match(req).then(hit=>hit||(req.mode==='navigate'?caches.match('./index.html'):Promise.reject(new Error('offline'))))));
  }else{
    e.respondWith(caches.match(req).then(hit=>{
      const net=fetch(req).then(res=>{const c=res.clone();caches.open(C).then(s=>s.put(req,c)).catch(()=>{});return res;}).catch(()=>hit);
      return hit||net;
    }));
  }
});
