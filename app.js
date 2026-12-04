// SwipePick — 滑动审图：上滑收藏，下滑粉碎删，左右翻页
// Inspired by CleanSweep / PhotoSwipe / CleanPhotos (see README)
const $ = s => document.querySelector(s);
const KEY = 'swipepick_v1';

const SEEDS = ['mountain','city','cat','ocean','forest','food','sunset','flower','dog','beach','lake','night','coffee','street','garden','sky','village','desert','island','river'];
const defaultPhotos = SEEDS.map((s,i)=>({
  id:'p'+i,
  src:`https://picsum.photos/seed/${s}/700/1000`,
  thumb:`https://picsum.photos/seed/${s}/300/300`,
  date:`2026-11-${String((i%28)+1).padStart(2,'0')}`,
  album: i%3===0?'相机':(i%3===1?'截图':'下载'),
  imported:false
}));

let state = load() || { photos:[...defaultPhotos], queue:[], idx:0, trash:[], favs:[], session:{deleted:0,fav:0,kept:0}, settings:{mode:'trash', sensitivity:80, reduceMotion:false, sortNewest:true}, history:[] };
let drag = {active:false,sx:0,sy:0,dx:0,dy:0};
let undoTimer=null, lock=false;

function load(){ try{ return JSON.parse(localStorage.getItem(KEY)) }catch{ return null } }
function save(){ localStorage.setItem(KEY, JSON.stringify(state)) }
function current(){ return state.queue[state.idx] }
function totals(){
  $('#statTotal').textContent = state.photos.length;
  $('#statPending').textContent = state.trash.length;
  $('#statFav').textContent = state.favs.length;
  $('#heroCount').textContent = state.queue.length ? state.queue.length+' 张' : state.photos.length+' 张';
  const done = state.photos.length - state.queue.length;
  $('#heroProgress').style.width = state.photos.length ? (done/state.photos.length*100)+'%' : '0';
  $('#sessDeleted').textContent = state.session.deleted;
  $('#sessFav').textContent = state.session.fav;
  $('#sessKept').textContent = state.session.kept;
  $('#trashSelected').textContent = state.trash.length;
  $('#trashTotal').textContent = state.trash.length;
}
function renderHome(){
  totals();
  const grid = $('#homeGrid'); grid.innerHTML='';
  const photos = state.sortNewest ? [...state.photos].sort((a,b)=>b.date.localeCompare(a.date)) : state.photos;
  photos.slice(0,9).forEach(p=>{ const img=document.createElement('img'); img.src=p.thumb; img.alt=''; img.loading='lazy'; grid.appendChild(img); });
  const fav = state.favs.length, del = state.trash.length;
  $('#sessionText').textContent = state.queue.length ? `队列里还剩 ${state.queue.length} 张刷完，删除 ${del} 张，收藏 ${fav} 张。` : '还没开始，点开始审图就进入全屏刷图。';
}
function buildQueue(){
  let list = [...state.photos];
  const alb = $('#albumSelect').value;
  if(alb==='recent') list=list.filter(p=>p.date>='2026-11-20');
  if(alb==='fav') list=list.filter(p=>state.favs.includes(p.id));
  if(alb==='imported') list=list.filter(p=>p.imported);
  if($('#sortNewest').checked) list.sort((a,b)=>b.date.localeCompare(a.date));
  state.queue=list; state.idx=0; state.session={deleted:0,fav:0,kept:0}; state.history=[]; save();
}
function showView(name){
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  $('#view-'+name).classList.add('active');
  document.querySelectorAll('.tabbar button').forEach(b=>b.classList.toggle('on', b.dataset.nav===name));
  window.scrollTo(0,0);
}
function startReview(){
  buildQueue(); showView('review'); renderReview();
}
function renderReview(){
  const p=current();
  if(!p){ showDone(); return }
  const img=$('#reviewImg');
  img.src=p.src; img.style.transform=''; img.style.opacity='1';
  $('#reviewCounter').textContent = `${state.idx+1} / ${state.queue.length}`;
}
function showDone(){
  const s=$('#doneSheet'); s.hidden=false;
  $('#doneStats').textContent = `这轮删了 ${state.session.deleted} 张，收藏 ${state.session.fav} 张，保留 ${state.session.kept} 张。`;
  $('#reviewImg').style.opacity='.25';
}
function showCapsule(id, prog){
  const el=$(id);
  el.style.opacity = Math.min(1, Math.max(0, prog*1.4));
  el.style.transform = `scale(${0.7 + Math.min(0.5, Math.max(0,prog)*0.3)})`;
  el.classList.toggle('show', prog>0.25);
}
function clearCapsules(){ document.querySelectorAll('.review-capsule').forEach(e=>{e.style.opacity=0;e.classList.remove('show')}) }
function pointerPos(e){ return {x:e.clientX, y:e.clientY} }
const stage=$('#reviewStage');
stage.addEventListener('pointerdown', e=>{
  if(lock || !current()) return;
  if(e.target.closest('button')) return;
  drag.active=true; drag.sx=e.clientX; drag.sy=e.clientY; drag.dx=0; drag.dy=0;
  stage.setPointerCapture(e.pointerId);
  stage.classList.add('dragging');
});
stage.addEventListener('pointermove', e=>{
  if(!drag.active) return;
  drag.dx=e.clientX-drag.sx; drag.dy=e.clientY-drag.sy;
  const img=$('#reviewImg');
  const rot = drag.dx*0.06;
  img.style.transform=`translate(${drag.dx}px, ${drag.dy}px) rotate(${rot}deg) scale(1.02)`;
  const th=state.settings.sensitivity;
  const upP = drag.dy<0 ? Math.min(1, -drag.dy/th) : 0;
  const dnP = drag.dy>0 ? Math.min(1, drag.dy/th) : 0;
  const lfP = drag.dx<0 ? Math.min(1, -drag.dx/th) : 0;
  const rtP = drag.dx>0 ? Math.min(1, drag.dx/th) : 0;
  showCapsule('#capsuleFav', upP); showCapsule('#capsuleDel', dnP);
  showCapsule('#capsulePrev', rtP); showCapsule('#capsuleNext', lfP);
});
async function endDrag(){
  if(!drag.active) return;
  drag.active=false; stage.classList.remove('dragging');
  const p=current(); if(!p) return;
  const th=state.settings.sensitivity;
  const {dx,dy}=drag;
  clearCapsules();
  const img=$('#reviewImg');
  if(dy < -th){ await favCurrent(p, img); }
  else if(dy > th){ await trashCurrent(p, img); }
  else if(dx > th){ keepCurrent('prev'); }
  else if(dx < -th){ keepCurrent('next'); }
  else { img.style.transform=''; }
  drag.dx=drag.dy=0;
}
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);

function pushHistory(action, photoId){
  state.history.push({action, photoId}); if(state.history.length>30) state.history.shift();
}
function keepCurrent(dir){
  const p=current(); if(!p) return;
  pushHistory(dir, p.id);
  state.session.kept++;
  if(dir==='next') state.idx++;
  else { if(state.idx>0) state.idx--; else state.idx=state.queue.length-1; }
  save(); renderReview(); showUndo('已保留');
}
async function favCurrent(p, img){
  pushHistory('fav', p.id);
  if(!state.favs.includes(p.id)) state.favs.push(p.id);
  state.session.fav++;
  img.style.transition = state.settings.reduceMotion ? 'none':'transform .22s ease-out, opacity .22s';
  img.style.transform='translateY(-30px) scale(1.05)'; img.style.opacity='.9';
  await wait(180);
  state.idx++; save(); renderReview(); showUndo('已收藏 ⭐');
  img.style.transition='';
}
async function trashCurrent(p, img){
  lock=true;
  pushHistory('trash', p.id);
  state.session.deleted++;
  // shred animation: split photo into 6x8 tiles flying apart like iOS delete
  if(state.settings.reduceMotion){ img.style.opacity='0'; await wait(200); }
  else { await shredAnimation(img); }
  state.trash.push(p.id);
  state.idx++; save(); renderReview(); showUndo('已移到待删除');
  lock=false;
}
function shredAnimation(img){
  return new Promise(res=>{
    const rect=img.getBoundingClientRect();
    const layer=$('#particleLayer'); layer.innerHTML='';
    const cols=6, rows=8, tw=rect.width/cols, th=rect.height/rows;
    const src=img.dataset.src || img.src;
    for(let r=0;r<rows;r++) for(let c=0;c<cols;c++){
      const d=document.createElement('div');
      d.className='particle';
      d.style.left=(c*tw)+'px'; d.style.top=(r*th)+'px';
      d.style.width=tw+'px'; d.style.height=th+'px';
      d.style.backgroundImage=`url(${src})`;
      d.style.backgroundSize=`${rect.width}px ${rect.height}px`;
      d.style.backgroundPosition=`-${c*tw}px -${r*th}px`;
      layer.appendChild(d);
      const vx=(c-cols/2)*(12+Math.random()*18), vy=(r-rows/2)*(10+Math.random()*20)+40;
      d.animate([{transform:'translate(0,0) scale(1)',opacity:1},{transform:`translate(${vx}px,${vy}px) scale(.2) rotate(${Math.random()*90-45}deg)`,opacity:0}],{duration:520+Math.random()*260,easing:'cubic-bezier(.2,.7,.3,1)',fill:'forwards'});
    }
    img.style.opacity='0';
    setTimeout(()=>{ layer.innerHTML=''; img.style.opacity='1'; res(); }, 780);
  });
}
function showUndo(text){
  const p=$('#undoPill'); p.firstChild.textContent=text+' ';
  p.classList.add('show'); clearTimeout(undoTimer);
  undoTimer=setTimeout(()=>p.classList.remove('show'), 3200);
}
function wait(ms){ return new Promise(r=>setTimeout(r,ms)) }
$('#undoBtn').addEventListener('click', ()=>{
  const h=state.history.pop(); if(!h) return;
  if(h.action==='trash') state.trash=state.trash.filter(id=>id!==h.photoId);
  if(h.action==='fav') state.favs=state.favs.filter(id=>id!==h.photoId);
  // light undo: go back one in queue if applicable
  if(state.idx>0) state.idx--;
  save(); renderReview(); $('#undoPill').classList.remove('show');
});

// Nav
document.querySelectorAll('[data-nav]').forEach(b=>b.addEventListener('click', ()=>{ showView(b.dataset.nav); if(b.dataset.nav==='home') renderHome(); if(b.dataset.nav==='trash') renderTrash(); }));
$('#startBtn').addEventListener('click', startReview);
$('#viewAllBtn').addEventListener('click', startReview);
$('#albumPickerBtn').addEventListener('click', ()=>{ const s=$('#albumSelect'); s.hidden=!s.hidden; s.focus(); });
$('#albumSelect').addEventListener('change', e=>{ $('#albumName').textContent=e.target.selectedOptions[0].text; e.target.hidden=true; });
$('#reviewExit').addEventListener('click', ()=>{ showView('home'); renderHome(); });
$('#doneHome').addEventListener('click', ()=>{ showView('home'); renderHome(); });
$('#doneToTrash').addEventListener('click', ()=>{ $('#doneSheet').hidden=true; showView('trash'); renderTrash(); });
$('#importInput').addEventListener('change', e=>{
  [...e.target.files].forEach((f,i)=>{
    const url=URL.createObjectURL(f);
    state.photos.push({id:'imp'+Date.now()+i, src:url, thumb:url, date:new Date().toISOString().slice(0,10), album:'我导入的', imported:true});
  }); save(); renderHome();
});

// Trash
function renderTrash(){
  const grid=$('#trashGrid'); grid.innerHTML='';
  const items=state.photos.filter(p=>state.trash.includes(p.id));
  $('#trashEmpty').hidden = items.length>0;
  items.forEach(p=>{
    const d=document.createElement('div'); d.className='item';
    const img=document.createElement('img'); img.src=p.thumb;
    const t=document.createElement('div'); t.className='tick'; t.textContent='✓';
    d.append(img,t); grid.appendChild(d);
  });
  totals();
  const mode=state.settings.mode;
  $('#segTrash').classList.toggle('seg-on', mode==='trash');
  $('#segDirect').classList.toggle('seg-on', mode==='direct');
  $('#confirmTrashBtn').textContent = mode==='trash' ? '移入回收站 ›' : '确认直接删除 ›';
  $('#segNote').textContent = mode==='trash' ? '开回收站时，误删还能恢复；直接删除会跳过回收站。' : '直接删除模式：点确认会永久移除（演示版先从队列移除）。';
}
$('#segTrash').addEventListener('click', ()=>{ state.settings.mode='trash'; save(); renderTrash(); syncSettings(); });
$('#segDirect').addEventListener('click', ()=>{ state.settings.mode='direct'; save(); renderTrash(); syncSettings(); });
$('#confirmTrashBtn').addEventListener('click', ()=>{
  if(!state.trash.length) return;
  const msg = state.settings.mode==='trash' ? '已移入回收站' : '已直接删除';
  state.photos=state.photos.filter(p=>!state.trash.includes(p.id));
  if(state.settings.mode==='trash'){ /* keep record via trash ids cleared */ }
  state.trash=[]; save(); renderTrash(); renderHome(); alert(msg);
});
$('#clearTrashBtn').addEventListener('click', ()=>{ state.trash=[]; save(); renderTrash(); renderHome(); });
$('#restoreAllBtn').addEventListener('click', ()=>{ state.trash=[]; save(); renderTrash(); renderHome(); });

// Settings
function syncSettings(){
  document.querySelectorAll('input[name=delMode]').forEach(r=>r.checked=(r.value===state.settings.mode));
  $('#sensitivity').value=state.settings.sensitivity; $('#sensVal').textContent=state.settings.sensitivity+'px';
  $('#reduceMotion').checked=state.settings.reduceMotion; $('#sortNewest').checked=state.settings.sortNewest;
}
document.querySelectorAll('input[name=delMode]').forEach(r=>r.addEventListener('change', ()=>{ state.settings.mode=r.value; save(); renderTrash(); }));
$('#sensitivity').addEventListener('input', e=>{ state.settings.sensitivity=+e.target.value; $('#sensVal').textContent=e.target.value+'px'; save(); });
$('#reduceMotion').addEventListener('change', e=>{ state.settings.reduceMotion=e.target.checked; save(); });
$('#sortNewest').addEventListener('change', e=>{ state.settings.sortNewest=e.target.checked; save(); renderHome(); });
$('#resetBtn').addEventListener('click', ()=>{ localStorage.removeItem(KEY); location.reload(); });

// Init
syncSettings(); renderHome(); renderTrash(); renderReview();
