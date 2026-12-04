// SwipePick — 滑动审图：上滑收藏，下滑粉碎删，左右翻页
// Inspired by CleanSweep / PhotoSwipe / CleanPhotos (see README)
// v6 修复：左右滑弹回 bug——阈值改视宽22-25%且夹住旧灵敏度、fling 改120ms窗口真实速度、松手事件带最终坐标。
// v5 现代化：全站去 emoji，改 2D SVG 图标，filter 胶囊只剩图标+两字，PWA 可安装。
// v3 新增：删除仪式「碎纸机 / 火烧」可切（设置页胶囊切换），保留粉碎版；去掉 GPU 字段、纸条层偏移修正。
// v2 修复：
//  1) 丝滑手势：全程 requestAnimationFrame + translate3d/rotate/scale（GPU 合成层），
//     will-change + backface-visibility，touch-action:none，速度甩动 fling，
//     越界回弹 cubic-bezier overshoot 弹簧，下一张卡片随偏移 scale 放大，胶囊随偏移渐显。
//  2) 20 张 demo 图互不重复：picsum 固定不同 ID（不是 seed；seed 会撞到同一张），
//     进入审图前预加载 + 解码下一张，加载失败走带编号的备用图，绝不全返回同一张。
const $ = s => document.querySelector(s);
const KEY = 'swipepick_v2';
const OLD_KEY = 'swipepick_v1';

// Picsum 固定 ID：不同 ID 一定是不同照片（已逐张验 MD5 互不相同）
const PIC_IDS = [10,1015,1016,1018,1025,1035,1043,1050,1060,1080,1081,1082,1084,164,274,309,431,823,870,1006];
const defaultPhotos = PIC_IDS.map((pid,i)=>({
  id:'p'+i,
  picId:pid,
  src:`https://picsum.photos/id/${pid}/600/900`,
  thumb:`https://picsum.photos/id/${pid}/300/300`,
  fallback:`https://picsum.photos/seed/swipepick-${pid}/600/900`,
  date:`2026-11-${String((i%28)+1).padStart(2,'0')}`,
  album: i%3===0?'相机':(i%3===1?'截图':'下载'),
  imported:false
}));

function load(){
  try{
    const v2 = JSON.parse(localStorage.getItem(KEY));
    if(v2 && v2.photos && v2.photos[0] && v2.photos[0].picId) return v2;
    if(v2) return { ...v2, photos:[...defaultPhotos], queue:[], idx:0 }; // 旧种子图 -> 换新图，保留收藏/待删/设置
    const v1 = JSON.parse(localStorage.getItem(OLD_KEY));
    if(v1) return { ...v1, photos:[...defaultPhotos], queue:[], idx:0 };
  }catch{}
  return null;
}
let state = load() || { photos:[...defaultPhotos], queue:[], idx:0, trash:[], favs:[], session:{deleted:0,fav:0,kept:0}, settings:{mode:'trash', ritual:'shred', sensitivity:60, reduceMotion:false, sortNewest:true}, history:[] };
if(state.settings && state.settings.sensitivity > 100) state.settings.sensitivity = 70; // 旧版_slider 140 会让左右滑总弹回，夹住
save();

let drag = {active:false, sx:0, sy:0, dx:0, dy:0, vx:0, vy:0, samples:[], raf:0};
let undoTimer=null, lock=false;
const preloadCache = new Map();

function save(){ try{ localStorage.setItem(KEY, JSON.stringify(state)) }catch{} }
function current(){ return state.queue[state.idx] }
function nextPhoto(){ return state.queue[state.idx+1] || null }

// ---------- 预加载：解决“滑了半天还是同一张”（新图没下完时浏览器会继续显示旧图）----------
function preloadPhoto(p){
  if(!p || !p.src) return Promise.resolve(false);
  if(preloadCache.has(p.src)) return preloadCache.get(p.src);
  const im = new Image();
  im.decoding = 'async';
  const pr = new Promise(res=>{
    im.onload = ()=>{ if(im.decode) im.decode().catch(()=>{}); res(true); };
    im.onerror = ()=>{
      const fb = p.fallback;
      if(fb && p.src !== fb){ p.src = fb; im.src = fb; } else res(false);
    };
    im.src = p.src;
  });
  preloadCache.set(p.src, pr);
  return pr;
}
function preloadQueue(){
  if(!state.queue.length) return;
  // 先预加载当前 + 后面几张，审图时立刻能滑；其余空闲时后台下完
  state.queue.slice(state.idx, state.idx+6).forEach(preloadPhoto);
  const rest = ()=> state.queue.forEach(preloadPhoto);
  if('requestIdleCallback' in window) requestIdleCallback(rest, {timeout:2500});
  else setTimeout(rest, 200);
}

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
  const photos = state.settings.sortNewest ? [...state.photos].sort((a,b)=>b.date.localeCompare(a.date)) : state.photos;
  photos.slice(0,9).forEach(p=>{ const img=document.createElement('img'); img.src=p.thumb; img.alt=''; img.loading='lazy'; img.decoding='async'; grid.appendChild(img); });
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
  buildQueue(); showView('review'); renderReview(); preloadQueue();
}
function setImgSrc(img, p){
  if(!p){ img.removeAttribute('src'); return; }
  if(img.dataset.src !== p.src){
    img.dataset.src = p.src;
    img.src = p.src;
    preloadPhoto(p);
  }
}
function renderReview(){
  const p = current();
  const img = $('#reviewImg'), nxt = $('#reviewImgNext');
  $('#doneSheet').hidden = !!p;
  if(!p){ showDone(); return; }
  img.style.transition = 'none';
  img.style.transform = 'translate3d(0,0,0) rotate(0deg)';
  img.style.opacity = '1';
  setImgSrc(img, p);
  const np = nextPhoto();
  setImgSrc(nxt, np);
  nxt.style.transform = 'translate3d(0,0,0) scale(0.92)';
  nxt.style.opacity = '0.9';
  $('#reviewCounter').textContent = `${state.idx+1} / ${state.queue.length}`;
  preloadQueue();
}
function showDone(){
  const s=$('#doneSheet'); s.hidden=false;
  $('#doneStats').textContent = `这轮删了 ${state.session.deleted} 张，收藏 ${state.session.fav} 张，保留 ${state.session.kept} 张。`;
  const img=$('#reviewImg'); img.style.opacity='.25'; img.style.transform='translate3d(0,0,0)';
  const nxt=$('#reviewImgNext'); if(nxt) nxt.style.opacity='0';
}

// 胶囊：保留居中变换（之前 scale 覆盖了 translateX/Y，会跳位）
function showCapsule(id, prog, axis){
  const el=$(id); if(!el) return;
  const p = Math.min(1, Math.max(0, prog));
  el.style.opacity = String(Math.min(1, p*1.4));
  const sc = 0.7 + p*0.3;
  el.style.transform = axis==='y' ? `translateY(-50%) scale(${sc})` : `translateX(-50%) scale(${sc})`;
  el.classList.toggle('show', p>0.25);
}
function clearCapsules(){ document.querySelectorAll('.review-capsule').forEach(e=>{e.style.opacity='0'; e.classList.remove('show')}) }

// ---------- 丝滑拖动：rAF + translate3d，下一张 scale 跟随，胶囊随偏移 ----------
function applyDragTransform(){
  const img = $('#reviewImg'), nxt = $('#reviewImgNext');
  const {dx, dy} = drag;
  const rot = dx * 0.05;
  img.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${rot}deg)`;
  const dist = Math.hypot(dx, dy);
  const prog = Math.min(1, dist / 220); // 220px 拖满，下一张从 0.92 放大到 1
  if(nxt){
    nxt.style.transform = `translate3d(0,0,0) scale(${0.92 + prog*0.08})`;
    nxt.style.opacity = String(0.85 + prog*0.15);
  }
  const th = state.settings.sensitivity;
  showCapsule('#capsuleFav', dy<0 ? Math.min(1,-dy/th) : 0, 'x');
  showCapsule('#capsuleDel', dy>0 ? Math.min(1, dy/th) : 0, 'x');
  showCapsule('#capsulePrev', dx>0 ? Math.min(1, dx/th) : 0, 'y');
  showCapsule('#capsuleNext', dx<0 ? Math.min(1,-dx/th) : 0, 'y');
}
function scheduleApply(){
  if(drag.raf) return;
  drag.raf = requestAnimationFrame(()=>{ drag.raf = 0; if(drag.active) applyDragTransform(); });
}
function animateImg(endTransform, endOpacity, duration, easing){
  const img = $('#reviewImg');
  const start = img.style.transform || 'translate3d(0,0,0) rotate(0deg)';
  const startOp = parseFloat(img.style.opacity || '1');
  const anim = img.animate(
    [{transform:start, opacity:startOp}, {transform:endTransform, opacity:endOpacity}],
    {duration: duration||280, easing: easing||'cubic-bezier(.2,.7,.3,1)', fill:'forwards'}
  );
  return anim.finished.catch(()=>{}).then(()=>{ try{anim.cancel()}catch{} });
}
async function springBack(){
  const img = $('#reviewImg'), nxt = $('#reviewImgNext');
  const start = img.style.transform || 'translate3d(0,0,0)';
  const anim = img.animate(
    [{transform:start}, {transform:'translate3d(0,0,0) rotate(0deg)'}],
    {duration:380, easing:'cubic-bezier(.34,1.56,.64,1)', fill:'forwards'} // overshoot 弹簧
  );
  const nxtAnim = nxt ? nxt.animate(
    [{transform:nxt.style.transform||'translate3d(0,0,0) scale(0.92)'}, {transform:'translate3d(0,0,0) scale(0.92)'}],
    {duration:380, easing:'cubic-bezier(.34,1.56,.64,1)', fill:'forwards'}
  ) : null;
  clearCapsules();
  await anim.finished.catch(()=>{});
  try{anim.cancel()}catch{}
  if(nxtAnim){ await nxtAnim.finished.catch(()=>{}); try{nxtAnim.cancel()}catch{} }
  img.style.transform = 'translate3d(0,0,0) rotate(0deg)';
  if(nxt) nxt.style.transform = 'translate3d(0,0,0) scale(0.92)';
}

const stage = $('#reviewStage');
stage.addEventListener('pointerdown', e=>{
  if(lock || !current()) return;
  if(e.target.closest('button')) return;
  if(e.pointerType==='mouse' && e.button!==0) return;
  e.preventDefault();
  drag.active = true; drag.sx = e.clientX; drag.sy = e.clientY; drag.dx = 0; drag.dy = 0;
  drag.vx = 0; drag.vy = 0; drag.samples = [{x:e.clientX, y:e.clientY, t:performance.now()}];
  try{ stage.setPointerCapture(e.pointerId) }catch{}
  stage.classList.add('dragging');
  const img = $('#reviewImg'); img.style.transition = 'none';
});
stage.addEventListener('pointermove', e=>{
  if(!drag.active) return;
  e.preventDefault();
  drag.dx = e.clientX - drag.sx; drag.dy = e.clientY - drag.sy;
  const now = performance.now();
  drag.samples.push({x:e.clientX, y:e.clientY, t:now});
  if(drag.samples.length > 6) drag.samples.shift();
  // 速度：取最近 120ms 窗口的平均速度（px/ms）
  // 旧 EMA 0.7 衰减会把快速甩动压掉，fling 判定失效、滑一下就弹回
  if(drag.samples.length > 1){
    const now2 = performance.now();
    const win = drag.samples.filter(sm => now2 - sm.t <= 120);
    const a = win.length > 1 ? win[0] : drag.samples[0];
    const b = drag.samples[drag.samples.length-1];
    const dt = Math.max(16, b.t - a.t);
    drag.vx = (b.x - a.x) / dt;
    drag.vy = (b.y - a.y) / dt;
  }
  scheduleApply();
}, {passive:false});
stage.addEventListener('touchmove', e=>{ if(drag.active) e.preventDefault(); }, {passive:false});

async function endDrag(e){
  if(!drag.active) return;
  // 松手事件带最终坐标：快速甩动时 pointermove 可能已滞后，用事件坐标补最后位移
  if(e && typeof e.clientX === 'number'){
    drag.dx = e.clientX - drag.sx; drag.dy = e.clientY - drag.sy;
    drag.samples.push({x:e.clientX, y:e.clientY, t:performance.now()});
    if(drag.samples.length > 8) drag.samples = drag.samples.slice(-8);
  }
  drag.active = false; stage.classList.remove('dragging');
  if(drag.raf){ cancelAnimationFrame(drag.raf); drag.raf = 0; }
  applyDragTransform(); // 落盘最后一帧，保证最终位移可见
  const p = current(); if(!p) return;
  const W0 = stage.clientWidth || 430;
  // 左右滑提交阈值：视宽 22-25%，且夹住旧灵敏度，避免 140 旧值让滑完也弹回
  const thH = Math.max(60, Math.min(state.settings.sensitivity, W0 * 0.25));
  const th = state.settings.sensitivity; // 上下滑保持原灵敏度
  const FLING = 0.5; // px/ms，120ms 窗口真实速度，甩一下就算
  const FLING_MIN = 18; // 甩动只需带一点位移，不用拖满
  // 重新按窗口算一次速度，覆盖 move 里可能滞后的值
  let rvx = drag.vx, rvy = drag.vy;
  if(drag.samples.length > 1){
    const now3 = performance.now();
    const win = drag.samples.filter(sm => now3 - sm.t <= 120);
    const a = win.length > 1 ? win[0] : drag.samples[0];
    const b = drag.samples[drag.samples.length-1];
    const dt = Math.max(16, b.t - a.t);
    rvx = (b.x - a.x) / dt; rvy = (b.y - a.y) / dt;
  }
  const {dx, dy} = drag;
  const vx = rvx, vy = rvy;
  let action = null;
  if(Math.abs(dx) > Math.abs(dy)){
    if(dx < -thH || (vx < -FLING && dx < -FLING_MIN)) action = 'next';
    else if(dx > thH || (vx > FLING && dx > FLING_MIN)) action = 'prev';
  }else{
    if(dy < -th || (vy < -FLING && dy < -FLING_MIN)) action = 'fav';
    else if(dy > th || (vy > FLING && dy > FLING_MIN)) action = 'trash';
  }
  drag.dx = drag.dy = 0; drag.vx = drag.vy = 0; drag.samples = [];
  if(!action){ clearCapsules(); await springBack(); return; }
  lock = true;
  const W = stage.clientWidth || 430, H = stage.clientHeight || 800;
  const reduce = state.settings.reduceMotion;
  try{
    if(action === 'fav'){
      if(!reduce) await animateImg(`translate3d(${dx*0.4}px, ${-H*0.8}px, 0) rotate(${dx*0.03}deg)`, 0.9, 280);
      commitFav(p);
    }else if(action === 'trash'){
      // 先往下带一点，再原地粉碎（碎粒层按视口定位，飞出屏幕就碎不成了）
      if(!reduce) await animateImg(`translate3d(${dx*0.3}px, 80px, 0) rotate(${dx*0.02}deg) scale(0.98)`, 1, 200);
      await commitTrash(p);
    }else if(action === 'next'){
      if(!reduce) await animateImg(`translate3d(${-W*1.15}px, ${dy*0.4}px, 0) rotate(-8deg)`, 1, 280);
      commitKeep('next');
    }else if(action === 'prev'){
      if(!reduce) await animateImg(`translate3d(${W*1.15}px, ${dy*0.4}px, 0) rotate(8deg)`, 1, 280);
      commitKeep('prev');
    }
  }finally{
    clearCapsules();
    lock = false;
  }
}
stage.addEventListener('pointerup', e=>endDrag(e));
stage.addEventListener('pointercancel', e=>endDrag(e));

// 桌面键盘也通（方便在电脑上验证手势）
document.addEventListener('keydown', async e=>{
  if(!$('#view-review').classList.contains('active') || lock || !current()) return;
  const map = {ArrowLeft:'next', ArrowRight:'prev', ArrowUp:'fav', ArrowDown:'trash'};
  const a = map[e.key]; if(!a) return;
  e.preventDefault();
  lock = true;
  const p = current();
  try{
    if(a==='fav'){ commitFav(p); }
    else if(a==='trash'){ await commitTrash(p); }
    else commitKeep(a);
  }finally{ lock = false; }
});

function pushHistory(action, photoId){
  state.history.push({action, photoId}); if(state.history.length>30) state.history.shift();
}
function commitKeep(dir){
  const p = current(); if(!p) return;
  pushHistory(dir, p.id);
  state.session.kept++;
  if(dir==='next') state.idx++;
  else { state.idx = state.idx>0 ? state.idx-1 : state.queue.length-1; }
  save(); renderReview(); showUndo('已保留');
}
function commitFav(p){
  pushHistory('fav', p.id);
  if(!state.favs.includes(p.id)) state.favs.push(p.id);
  state.session.fav++;
  state.idx++; save(); renderReview(); showUndo('已收藏');
}
async function commitTrash(p){
  const img = $('#reviewImg');
  pushHistory('trash', p.id);
  state.session.deleted++;
  const ritual = (state.settings && state.settings.ritual) || 'shred';
  if(ritual === 'shredder'){ await shredderAnimation(img); }
  else if(ritual === 'burn'){ await burnAnimation(img); }
  else if(ritual === 'sea'){ await seaAnimation(img); }
  else {
    img.style.transform = 'translate3d(0,0,0)';
    if(state.settings.reduceMotion){ img.style.opacity='0'; await wait(200); }
    else { await shredAnimation(img); }
  }
  state.trash.push(p.id);
  state.idx++; save(); renderReview(); showUndo('已移到待删除');
}
function fitImageRect(img){
  const stageRect = $('#reviewStage').getBoundingClientRect();
  const r = img.getBoundingClientRect();
  if(r.width > 2 && r.height > 2) return r;
  // 图片还没渲染 / object-fit cover 的实际内容框：退化到 stage 全尺寸
  return { left: stageRect.left, top: stageRect.top, width: stageRect.width, height: stageRect.height };
}
function shredAnimation(img){
  return new Promise(res=>{
    const rect = fitImageRect(img);
    const layer = $('#particleLayer'); layer.innerHTML='';
    const cols=6, rows=8, tw=rect.width/cols, th=rect.height/rows;
    const src = img.dataset.src || img.src;
    // 粒子定位按 rect 相对 stage 的偏移
    const stageRect = $('#reviewStage').getBoundingClientRect();
    const offX = rect.left - stageRect.left, offY = rect.top - stageRect.top;
    for(let r=0;r<rows;r++) for(let c=0;c<cols;c++){
      const d=document.createElement('div');
      d.className='particle';
      d.style.left=(offX + c*tw)+'px'; d.style.top=(offY + r*th)+'px';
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
/* ===== 仪式 1：碎纸机 =====
   照片先被下滑带到屏幕底部中央的黑色槽口，压扁吸入，
   然后撕成竖条纸屑旋转掉落消失。只在操作时出现。 */
async function shredderAnimation(img){
  const stage = $('#reviewStage');
  const stageRect = stage.getBoundingClientRect();
  const rect = fitImageRect(img);
  const offX = rect.left - stageRect.left, offY = rect.top - stageRect.top;
  const slotEl = $('#shredderUI');
  const slotRect = slotEl.querySelector('.shredder-slot').getBoundingClientRect();
  const slotY = slotRect.top - stageRect.top;
  slotEl.hidden = false;
  // 1) 照片往槽口下沉
  img.style.transition = 'none'; img.style.opacity = '1';
  const sinkTargetY = slotY - 8;
  const sink = img.animate([
    { transform: img.style.transform || 'translate3d(0,0,0)' },
    { transform: `translate3d(0px, ${Math.max(0, sinkTargetY - 0)}px, 0) scaleY(.55) scaleX(1.04)` }
  ], { duration: 420, easing: 'cubic-bezier(.3,.7,.4,1)', fill: 'forwards' });
  await sink.finished.catch(()=>{}); try{sink.cancel()}catch{}
  img.style.transform = `translate3d(0px, ${Math.max(0, sinkTargetY)}px, 0) scaleY(.55) scaleX(1.04)`;
  // 小震动一下，模拟吞纸
  const shake = img.animate([
    { transform: img.style.transform }, { transform: `translate3d(-4px,${sinkTargetY+2}px,0) scaleY(.45)` },
    { transform: `translate3d(4px,${sinkTargetY+2}px,0) scaleY(.42) scaleX(1.02)` },
    { transform: `translate3d(0px,${sinkTargetY}px,0) scaleY(.45)` }
  ], { duration: 260, easing: 'ease-in-out', fill: 'forwards' });
  await shake.finished.catch(()=>{}); try{shake.cancel()}catch{}
  // 2) 竖条纸屑
  const layer = $('#ritualLayer'); layer.innerHTML='';
  const src = img.dataset.src || img.src;
  const strips = 9, stripW = rect.width / strips;
  for(let i=0;i<strips;i++){
    const st = document.createElement('div');
    st.className = 'shred-strip';
    st.style.left = (offX + i*stripW) + 'px';
    st.style.top = (offY + sinkTargetY) + 'px';
    st.style.width = stripW + 'px';
    st.style.height = Math.min(rect.height*0.5, (stageRect.height - sinkTargetY - 20)) + 'px';
    st.style.setProperty('--strip-src', `url(${src})`);
    st.style.setProperty('--strip-size', `${rect.width}px ${rect.height}px`);
    st.style.backgroundPosition = `-${i*stripW}px -${sinkTargetY*0.55}px`;
    layer.appendChild(st);
    const dx = (i - strips/2) * (8 + Math.random()*14);
    const dy = 220 + Math.random()*160;
    const rot = (i%2?1:-1) * (10 + Math.random()*36);
    st.animate([
      { transform:'translate3d(0,0,0) rotate(0deg)', opacity:1 },
      { transform:`translate3d(${dx}px,${dy}px,0) rotate(${rot}deg)`, opacity:0 }
    ], { duration: 620 + Math.random()*300, delay: i*34, easing: 'cubic-bezier(.3,.6,.4,1)', fill:'forwards' });
  }
  img.style.opacity = '0';
  await wait(980);
  layer.innerHTML='';
  slotEl.hidden = true;
  img.style.opacity = '1'; img.style.transform = 'translate3d(0,0,0)';
}
/* ===== 仪式 2：火烧 =====
   火柴划一下 -> 火苗从底部往上窜 -> 边缘焦黑卷边 + 灰烬上升 -> 烧完消失 */
async function burnAnimation(img){
  const stage = $('#reviewStage');
  const stageRect = stage.getBoundingClientRect();
  const rect = fitImageRect(img);
  const offX = rect.left - stageRect.left, offY = rect.top - stageRect.top;
  const layer = $('#ritualLayer');
  const matchUI = $('#matchUI');
  img.style.transition='none'; img.style.opacity='1';
  img.style.transform='translate3d(0,0,0)';
  img.style.filter='';
  // 火柴从右下划进来，停在照片底部中央
  const matchX = offX + rect.width/2 - 20;
  const matchY = offY + rect.height - 96;
  matchUI.hidden = false;
  matchUI.style.left = (matchX + 70) + 'px';
  matchUI.style.top = (matchY + 30) + 'px';
  const flameEl = matchUI.querySelector('.flame');
  flameEl.style.opacity = '0'; flameEl.style.transform = 'scale(.2)';
  img.style.filter = 'brightness(1.12) saturate(1.08)';
  const strike = matchUI.querySelector('.match').animate([
    { transform:'translate3d(70px,26px,0) rotate(28deg)' },
    { transform:'translate3d(0,0,0) rotate(0deg)' }
  ], { duration: 340, easing:'cubic-bezier(.2,.7,.3,1)', fill:'forwards' });
  await strike.finished.catch(()=>{}); try{strike.cancel()}catch{}
  matchUI.querySelector('.match').style.transform='translate3d(0,0,0) rotate(0deg)';
  // 火苗长出来
  const flame = flameEl.animate([
    { opacity:0, transform:'scale(.2) translateY(8px)' },
    { opacity:1, transform:'scale(1.05) translateY(0)', offset:.55 },
    { opacity:1, transform:'scale(.96) translateY(0)' }
  ], { duration: 300, easing:'ease-out', fill:'forwards' });
  await flame.finished.catch(()=>{}); try{flame.cancel()}catch{}
  flameEl.style.opacity='1'; flameEl.style.transform='scale(1)';
  // 火苗晃动 + 焦黑从底部往上
  const flicker = flameEl.animate([
    { transform:'scale(1) rotate(-2deg)' }, { transform:'scale(1.07) rotate(2deg)' },
    { transform:'scale(.95) rotate(-1deg)' }, { transform:'scale(1.03) rotate(1deg)' }
  ], { duration: 220, easing:'ease-in-out', fill:'forwards' });
  const mask = document.createElement('div');
  mask.className='burn-mask';
  mask.style.left=offX+'px'; mask.style.top=offY+'px';
  mask.style.width=rect.width+'px'; mask.style.height=rect.height+'px';
  mask.style.opacity='0';
  layer.appendChild(mask);
  const burn = mask.animate([
    { opacity:0, transform:'translate3d(0,40px,0)' },
    { opacity:.55, transform:'translate3d(0,10px,0)', offset:.4 },
    { opacity:.92, transform:'translate3d(0,0,0) scaleY(1.02)' }
  ], { duration: 900, easing:'cubic-bezier(.3,.6,.3,1)', fill:'forwards' });
  const char = img.animate([
    { filter:'brightness(1.12) saturate(1.08)' },
    { filter:'brightness(.72) contrast(1.18) saturate(.5) sepia(.55)' }
  ], { duration: 900, easing:'ease-out', fill:'forwards' });
  // 灰烬 Canvas（粒子上升，可退场）
  const ashDone = ashParticles(stageRect, rect, offX, offY, 1100);
  await Promise.all([burn.finished.catch(()=>{}), char.finished.catch(()=>{}), ashDone]);
  try{burn.cancel()}catch{}; try{char.cancel()}catch{}; try{flicker.cancel()}catch{}
  flameEl.style.opacity='0';
  layer.innerHTML='';
  matchUI.hidden = true;
  img.style.opacity='0'; img.style.filter=''; img.style.transform='translate3d(0,0,0)';
  const reset = img.animate([{opacity:0},{opacity:1}], {duration:1, fill:'forwards'});
  await reset.finished.catch(()=>{}); try{reset.cancel()}catch{}
}
/* ===== 仪式 3：剪碎了随风飘向大海 =====
   照片先剪成小碎片，碎片随海风起伏、往画面远处/海面方向飘走淡出（蓝绿海风感）。 */
async function seaAnimation(img){
  const stage = $('#reviewStage');
  const stageRect = stage.getBoundingClientRect();
  const rect = fitImageRect(img);
  const offX = rect.left - stageRect.left, offY = rect.top - stageRect.top;
  const layer = $('#ritualLayer');
  img.style.transition='none'; img.style.opacity='1'; img.style.transform='translate3d(0,0,0)'; img.style.filter='';
  // 海面微光层（只在操作时浮现）
  const glow = document.createElement('div');
  glow.className='sea-glow'; glow.style.opacity='0';
  layer.appendChild(glow);
  const glowAnim = glow.animate([{opacity:0},{opacity:1,offset:.35},{opacity:0}],{duration:1500,easing:'ease-in-out',fill:'forwards'});
  // 剪碎成小片
  const cols=7, rows=10, tw=rect.width/cols, th=rect.height/rows;
  const src = img.dataset.src || img.src;
  const cx = offX + rect.width/2, cy = offY + rect.height*0.06; // 远处海面方向：画面上方的消失点
  const wind = (Math.random()<.5?-1:1)*(30+Math.random()*70); // 海风横向
  for(let r=0;r<rows;r++) for(let col=0;col<cols;col++){
    const d=document.createElement('div');
    d.className='sea-piece';
    const px = offX + col*tw, py = offY + r*th;
    d.style.left=px+'px'; d.style.top=py+'px';
    d.style.width=tw+'px'; d.style.height=th+'px';
    d.style.backgroundImage=`url(${src})`;
    d.style.backgroundSize=`${rect.width}px ${rect.height}px`;
    d.style.backgroundPosition=`-${col*tw}px -${r*th}px`;
    layer.appendChild(d);
    // 终点：向消失点飘，越远越小（透视），随风起伏
    const dx = (cx - px)*1.05 + wind + (Math.random()-.5)*40;
    const dy = (cy - py) - 40 + (Math.random()-.5)*30; // 往上飘向远处海面
    const wobble = (Math.random()-.5)*90; // 起伏
    const scale = 0.18 + Math.random()*0.22;
    const rot = (Math.random()-.5)*260;
    const dur = 1100 + Math.random()*500;
    const delay = (r*22 + Math.random()*120);
    d.animate([
      { transform:'translate3d(0,0,0) rotate(0deg) scale(1)', opacity:1 },
      { transform:`translate3d(${dx*0.45 + wobble}px, ${dy*0.4 - 18}px, 0) rotate(${rot*0.35}deg) scale(${1-(1-scale)*0.35})`, opacity:.9, offset:.45, easing:'ease-out' },
      { transform:`translate3d(${dx + wobble*0.6}px, ${dy}px, 0) rotate(${rot}deg) scale(${scale})`, opacity:0 }
    ], { duration: dur, delay, easing:'cubic-bezier(.25,.6,.35,1)', fill:'forwards' });
  }
  img.style.opacity='0';
  await Promise.all([glowAnim.finished.catch(()=>{}), wait(1650)]);
  try{glowAnim.cancel()}catch{}
  layer.innerHTML='';
  img.style.opacity='1'; img.style.transform='translate3d(0,0,0)';
}
function ashParticles(stageRect, rect, offX, offY, totalMs){
  return new Promise(res=>{
    const cv = $('#ashCanvas');
    if(!cv.getContext){ setTimeout(res, totalMs); return; }
    const dpr = Math.min(window.devicePixelRatio||1, 2);
    cv.width = stageRect.width*dpr; cv.height = stageRect.height*dpr;
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr,0,0,dpr,0,0);
    const N = 70, parts = [];
    for(let i=0;i<N;i++){
      parts.push({
        x: offX + Math.random()*rect.width,
        y: offY + rect.height - Math.random()*rect.height*0.35,
        vx: (Math.random()-.5)*1.4, vy: -(0.9 + Math.random()*2.2),
        r: 1 + Math.random()*3.2, life: 0, max: 55 + Math.random()*40,
        hue: Math.random()<.45 ? '255,'+Math.floor(120+Math.random()*80)+',20' : '60,55,45'
      });
    }
    const t0 = performance.now(); let raf = 0;
    function frame(now){
      ctx.clearRect(0,0,stageRect.width,stageRect.height);
      let alive = false;
      for(const q of parts){
        q.life++; q.x += q.vx; q.y += q.vy; q.vy -= 0.012; q.vx += (Math.random()-.5)*0.08;
        const fade = Math.max(0, 1 - q.life/q.max);
        if(fade>0){
          alive = true;
          ctx.beginPath();
          ctx.arc(q.x, q.y, q.r*fade+0.4, 0, Math.PI*2);
          ctx.fillStyle = `rgba(${q.hue},${(0.85*fade).toFixed(3)})`;
          ctx.fill();
        }
      }
      if(alive && now - t0 < totalMs + 700) raf = requestAnimationFrame(frame);
      else { ctx.clearRect(0,0,stageRect.width,stageRect.height); res(); }
    }
    raf = requestAnimationFrame(frame);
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
    const img=document.createElement('img'); img.src=p.thumb; img.loading='lazy'; img.decoding='async';
    const t=document.createElement('div'); t.className='tick'; t.innerHTML='<svg class="ic ic-sm" aria-hidden="true"><use href="#icon-check"/></svg>';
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
  state.trash=[]; save(); renderTrash(); renderHome(); alert(msg);
});
$('#clearTrashBtn').addEventListener('click', ()=>{ state.trash=[]; save(); renderTrash(); renderHome(); });
$('#restoreAllBtn').addEventListener('click', ()=>{ state.trash=[]; save(); renderTrash(); renderHome(); });

// Settings
function syncSettings(){
  if(!state.settings.ritual) state.settings.ritual='shred';
  const r = state.settings.ritual;
  document.querySelectorAll('.filter-item[data-ritual]').forEach(b=>{
    const on = b.dataset.ritual === r;
    b.classList.toggle('seg-on', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  const names = { shredder:'碎纸机 · 吸入撕条', burn:'火烧 · 点火焦边', sea:'飘海 · 剪碎飘走', shred:'粉碎 · 碎粒散开' };
  const pv = $('#ritualPreview'); if(pv) pv.textContent = '当前：' + (names[r]||names.shred) + '。点胶囊切换，下滑删除时只播对应仪式。';
  const pvt = $('#ritualPreviewTrash'); if(pvt) pvt.textContent = '删除仪式：' + (names[r]||names.shred);
  document.querySelectorAll('input[name=delMode]').forEach(r=>r.checked=(r.value===state.settings.mode));
  $('#sensitivity').value=state.settings.sensitivity; $('#sensVal').textContent=state.settings.sensitivity+'px';
  $('#reduceMotion').checked=state.settings.reduceMotion; $('#sortNewest').checked=state.settings.sortNewest;
}
document.querySelectorAll('input[name=delMode]').forEach(r=>r.addEventListener('change', ()=>{ state.settings.mode=r.value; save(); renderTrash(); }));
document.querySelectorAll('.filter-item[data-ritual]').forEach(b=>{
  b.addEventListener('click', ()=>{ state.settings.ritual=b.dataset.ritual; save(); syncSettings(); });
});
$('#sensitivity').addEventListener('input', e=>{ state.settings.sensitivity=+e.target.value; $('#sensVal').textContent=e.target.value+'px'; save(); });
$('#reduceMotion').addEventListener('change', e=>{ state.settings.reduceMotion=e.target.checked; save(); });
$('#sortNewest').addEventListener('change', e=>{ state.settings.sortNewest=e.target.checked; save(); renderHome(); });
$('#resetBtn').addEventListener('click', ()=>{ localStorage.removeItem(KEY); localStorage.removeItem(OLD_KEY); location.reload(); });

// Init
syncSettings(); renderHome(); renderTrash(); renderReview();
defaultPhotos.forEach(preloadPhoto); // 首页缩略图 + 审图图提前下好，滑起来不等待
