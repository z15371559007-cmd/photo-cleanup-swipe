// SwipePick — 滑动审图：上滑收藏，下滑粉碎删，左右翻页
// Inspired by CleanSweep / PhotoSwipe / CleanPhotos (see README)
// v12.1 缓存修复：号与 sw 缓存名、index 引用对齐到 12.1，sw 改 network-first 并删旧缓存，老用户重开自动拿新版
// v12 碎纸机卷轴版：卷轴机身固定屏底，48条等宽细纸条整齐吐出、从上往下匀速收没（底锚scaleY），无错落无旋转，1s单rAF纯transform/opacity
// v10 碎纸机1秒干净版：0-250变条/250-750卷曲消散/1000换图，删吸入抖动压扁纸屑槽UI；火烧/飘海/粉碎保持v9引擎
// v9 仪式全优化：火烧去 filter/backdrop-filter/逐像素，3 层 char/flame/ember 预渲染固定步进，碎纸机/飘海/粉碎单 rAF 对象池，全局清回流动画
// v8 仪式 60fps：offscreen 预渲染切片 + 单 rAF 主循环 + 纯 transform/opacity，删掉逐片 WAAPI 和 backdrop-filter/filter 逐帧动画。
// v7 去缩放：删除下一张随偏移 scale 放大（0.92→1.0），下一张保持静态原尺寸、滑动时不动、去掉 will-change，只剩顶层卡 translate3d+rotate 跟手。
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
  nxt.style.transform = 'translate3d(0,0,0)';
  nxt.style.opacity = '1';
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
  el.style.transform = axis==='y' ? 'translateY(-50%)' : 'translateX(-50%)';
  el.classList.toggle('show', p>0.25);
}
function clearCapsules(){ document.querySelectorAll('.review-capsule').forEach(e=>{e.style.opacity='0'; e.classList.remove('show')}) }

// ---------- 丝滑拖动：rAF + translate3d，顶层卡跟手，下一张不动，胶囊只淡显 ----------
function applyDragTransform(){
  const img = $('#reviewImg');
  const {dx, dy} = drag;
  const rot = dx * 0.05;
  img.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${rot}deg)`;
  // 下一张保持静态：不做 scale/opacity 插值、不动，避免缩放卡顿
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
  const img = $('#reviewImg');
  const start = img.style.transform || 'translate3d(0,0,0)';
  const anim = img.animate(
    [{transform:start}, {transform:'translate3d(0,0,0) rotate(0deg)'}],
    {duration:380, easing:'cubic-bezier(.34,1.56,.64,1)', fill:'forwards'} // overshoot 弹簧
  );
  clearCapsules();
  await anim.finished.catch(()=>{});
  try{anim.cancel()}catch{}
  img.style.transform = 'translate3d(0,0,0) rotate(0deg)';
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
      if(!reduce) await animateImg(`translate3d(${dx*0.3}px, 80px, 0) rotate(${dx*0.02}deg)`, 1, 200);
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
/* ===== v8 60fps 仪式引擎：offscreen 预渲染切片 + 单 rAF 主循环 + 对象池 =====
   原则：只用 transform translate3d / rotate / scale + opacity；切片一次画好缓存，
   动画时只平移缓存的 transform，禁止逐帧重绘大图、禁止 backdrop-filter/filter 逐帧动画。 */
function _rafAnim(duration, onUpdate){
  return new Promise(res=>{
    const t0 = performance.now();
    function frame(now){
      let t = (now - t0) / duration;
      if(t >= 1){ onUpdate(1); res(); return; }
      onUpdate(t);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
}
/* 按 cover 规则把当前 <img> 画到离屏 canvas，再切成 cols×rows 个缓存 tile（canvas） */
function _makeTiles(img, cols, rows){
  const stage = $('#reviewStage');
  const rect = stage.getBoundingClientRect();
  const W = Math.max(80, Math.round(rect.width));
  const H = Math.max(80, Math.round(rect.height));
  const full = document.createElement('canvas');
  full.width = W; full.height = H;
  const fctx = full.getContext('2d');
  const iw = img.naturalWidth || W, ih = img.naturalHeight || H;
  const scale = Math.max(W / iw, H / ih);
  const dw = iw * scale, dh = ih * scale;
  fctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
  const tw = Math.ceil(W / cols), th = Math.ceil(H / rows);
  const tiles = [];
  for(let r = 0; r < rows; r++){
    for(let c = 0; c < cols; c++){
      const tc = document.createElement('canvas');
      tc.width = tw; tc.height = th;
      tc.getContext('2d').drawImage(full, c * tw, r * th, tw, th, 0, 0, tw, th);
      tiles.push(tc);
    }
  }
  return { tiles, W, H, tw, th };
}
/* 粉碎：6×8 tile，单 rAF 主循环驱动 48 个 tile 的 transform/opacity */
function shredAnimation(img){
  return new Promise(async res=>{
    const { tiles, tw, th } = _makeTiles(img, 6, 8);
    const layer = $('#particleLayer'); layer.innerHTML = '';
    const els = [], factors = [];
    for(let i = 0; i < tiles.length; i++){
      const d = document.createElement('div');
      d.className = 'tile';
      d.style.left = ((i % 6) * tw) + 'px';
      d.style.top = (Math.floor(i / 6) * th) + 'px';
      d.style.width = tw + 'px';
      d.style.height = th + 'px';
      d.appendChild(tiles[i]);
      layer.appendChild(d);
      els.push(d);
      const c = i % 6, r = Math.floor(i / 6);
      factors.push({
        dx: (c - 2.5) * (14 + (i % 5) * 5),
        dy: (r - 3.5) * (12 + (i % 4) * 6) + 60,
        rot: ((i * 37) % 90) - 45
      });
    }
    img.style.opacity = '0';
    await _rafAnim(620, t=>{
      const e = 1 - Math.pow(1 - t, 3); /* easeOutCubic，一次到位不回弹 */
      for(let i = 0; i < els.length; i++){
        const f = factors[i];
        els[i].style.transform = `translate3d(${(f.dx * e).toFixed(1)}px, ${(f.dy * e).toFixed(1)}px, 0) rotate(${(f.rot * e).toFixed(1)}deg) scale(${(1 - e * 0.75).toFixed(2)})`;
        els[i].style.opacity = String(1 - Math.max(0, (t - 0.55) / 0.45));
      }
    });
    layer.innerHTML = ''; img.style.opacity = '1';
    res();
  });
}
/* ===== 仪式 1：碎纸机 v12（卷轴 + 48条整齐细条从上往下消失）=====
   机身 #shredderUI z7 盖在照片 z2 与条层 z4 之上：照片下滑时下半被机身遮住（过机感）。
   0-380ms 照片沿中线滑下穿进纸口（translateY 0→0.55H）；
   250-600ms 下沿吐出 48 条等宽细纸条（scaleY 0→1，顶锚机身下沿，长出，全部同一时长同一曲线）；
   600-985ms 整片从上往下收没：顶锚切底锚（scale=1 时切换无跳），scaleY 1→0 匀速，顶边下移、底边不动；
   985-1000ms 整片透明清掉。无随机错落、无旋转、无平移散开。单 rAF，纯 transform/opacity。 */
async function shredderAnimation(img){
  const stage = $('#reviewStage');
  const stageRect = stage.getBoundingClientRect();
  const ui = $('#shredderUI');
  const H = stageRect.height, W = stageRect.width;
  const machineH = 96, machineBottom = 26;
  const mouthY = H - machineBottom - machineH + 34; /* 机身下沿略上，纸条从这里长出 */
  const stripH = Math.round(H * 0.42);
  img.style.transition = 'none'; img.style.opacity = '1'; img.style.filter = '';
  img.style.transform = 'translate3d(0,0,0)'; img.style.willChange = 'transform,opacity';
  if(ui) ui.hidden = false;
  /* 预渲染细纸条：48 条等宽覆盖进纸口宽度（beltW=164 对齐 SVG 进纸缝），取中心带内容 */
  const STRIPS = 48, beltW = 164, stripW = beltW / STRIPS;
  const tiles = [];
  for(let i = 0; i < STRIPS; i++){
    const tc = document.createElement('canvas');
    tc.width = Math.max(1, Math.round(stripW)); tc.height = stripH;
    const cx = tc.getContext('2d');
    const sx = (W - beltW) / 2 + i * stripW * (W / beltW); /* 取中心带内容，与 14 条版同源 */
    cx.drawImage(img, sx, 0, (W / beltW) * stripW, img.naturalHeight || H, 0, 0, tc.width, stripH);
    tiles.push(tc);
  }
  const layer = $('#ritualLayer'); layer.innerHTML = '';
  const els = [];
  for(let i = 0; i < STRIPS; i++){
    const left = (W - beltW) / 2 + i * stripW;
    const d = document.createElement('div');
    d.className = 'shred-strip';
    d.style.left = left.toFixed(2) + 'px';
    d.style.top = mouthY + 'px';
    d.style.width = stripW.toFixed(2) + 'px';
    d.style.height = stripH + 'px';
    d.style.overflow = 'hidden';
    d.style.transformOrigin = '50% 0%';
    d.style.transform = 'translate3d(0px,0px,0) scaleY(0)';
    d.style.opacity = '0';
    const cv = tiles[i]; cv.style.width = stripW.toFixed(2) + 'px'; cv.style.height = stripH + 'px'; cv.style.display = 'block';
    d.appendChild(cv); layer.appendChild(d); els.push(d);
  }
  const feed = Math.round(H * 0.55);
  let originSwitched = false;
  await _rafAnim(1000, t=>{
    if(t < 0.38){
      /* 照片滑下过机：机身遮住下半，配合出纸口条初一冒头（条全部同步） */
      const f = t / 0.38, e = f * f * (3 - 2 * f); /* smoothstep */
      img.style.transform = `translate3d(0px, ${(feed * e).toFixed(1)}px, 0)`;
      const grow = Math.max(0, Math.min(1, (t - 0.25) / 0.35)); /* 250-600ms 长满 */
      for(let i = 0; i < els.length; i++){
        els[i].style.opacity = '1';
        els[i].style.transform = `translate3d(0px, 0px, 0) scaleY(${grow.toFixed(3)})`;
      }
    } else if(t < 0.60){
      /* 照片已过机，条继续长满到 1 */
      img.style.opacity = '0';
      const grow = Math.min(1, 0.9 + (t - 0.38) / 0.22 * 0.1 + 0.1 * ((t - 0.25) / 0.35 >= 1 ? 1 : 0));
      const full = Math.min(1, (t - 0.25) / 0.35);
      for(let i = 0; i < els.length; i++){
        els[i].style.opacity = '1';
        els[i].style.transform = `translate3d(0px, 0px, 0) scaleY(${full.toFixed(3)})`;
      }
    } else if(t < 0.985){
      /* 从上往下收没：scaleY 1→0，底锚，顶边匀速下移，全部同步 */
      img.style.opacity = '0';
      if(!originSwitched){
        originSwitched = true;
        for(let i = 0; i < els.length; i++) els[i].style.transformOrigin = '50% 100%';
      }
      const c = (t - 0.60) / 0.385; /* linear 匀速，不加速不散开 */
      const sc = Math.max(0, 1 - c);
      for(let i = 0; i < els.length; i++){
        els[i].style.transform = `translate3d(0px, 0px, 0) scaleY(${sc.toFixed(3)})`;
        els[i].style.opacity = '1';
      }
    } else {
      /* 最后清掉 */
      img.style.opacity = '0';
      for(let i = 0; i < els.length; i++){
        els[i].style.opacity = '0';
      }
    }
  });
  layer.innerHTML = '';
  if(ui) ui.hidden = true;
  img.style.opacity = '1'; img.style.transform = 'translate3d(0,0,0)';
}
/* ===== 仪式 2：火烧（v8：删掉 filter 逐帧动画，只用 mask transform/opacity + 火苗 + 灰烬）===== */
async function burnAnimation(img){
  const stage = $('#reviewStage');
  const stageRect = stage.getBoundingClientRect();
  const layer = $('#ritualLayer'); layer.innerHTML = '';
  const matchUI = $('#matchUI');
  img.style.transition = 'none'; img.style.opacity = '1';
  img.style.transform = 'translate3d(0,0,0)'; img.style.filter = '';
  const matchX = stageRect.width / 2 - 20;
  const matchY = stageRect.height - 150;
  matchUI.hidden = false;
  matchUI.style.left = (matchX + 70) + 'px';
  matchUI.style.top = matchY + 'px';
  const flameEl = matchUI.querySelector('.flame');
  flameEl.style.opacity = '0';
  const matchBody = matchUI.querySelector('.match');
  /* 火柴划入 260ms */
  await _rafAnim(260, t=>{
    const e = 1 - Math.pow(1 - t, 3);
    matchBody.style.transform = `translate3d(${(1 - e) * 70}px, ${(1 - e) * 26}px, 0) rotate(${(1 - e) * 28}deg)`;
  });
  matchBody.style.transform = 'translate3d(0,0,0) rotate(0deg)';
  /* 火苗长出 240ms */
  await _rafAnim(240, t=>{
    flameEl.style.opacity = t < 0.5 ? String(t * 2) : '1';
    const s = t < 0.5 ? 0.2 + (1.05 - 0.2) * (t / 0.5) : 1.05 - 0.09 * ((t - 0.5) / 0.5);
    flameEl.style.transform = `scale(${s.toFixed(3)}) translateY(0px)`;
  });
  flameEl.style.opacity = '1'; flameEl.style.transform = 'scale(0.96)';
  /* 焦黑 mask 全程 750ms 单 rAF：只动 transform+opacity */
  const mask = document.createElement('div');
  mask.className = 'burn-mask'; mask.style.opacity = '0';
  layer.appendChild(mask);
  /* v9：char 层只靠 mask 遮罩 opacity+translate，不用 filter 逐帧/一次性，char 色由 mask 渐变提供 */
  const ashDone = ashParticles(stageRect, stageRect.width, stageRect.height, 1000);
  await _rafAnim(750, t=>{
    mask.style.opacity = String(0.92 * (1 - Math.pow(1 - t, 2)));
    mask.style.transform = `translate3d(0px, ${(1 - t) * 30}px, 0) scaleY(${(1 + t * 0.03).toFixed(3)})`;
    flameEl.style.transform = `scale(${(0.96 + Math.sin(t * 22) * 0.06).toFixed(3)}) rotate(${(Math.sin(t * 17) * 2.5).toFixed(2)}deg)`;
  });
  await ashDone;
  flameEl.style.opacity = '0';
  layer.innerHTML = ''; matchUI.hidden = true;
  img.style.opacity = '0'; img.style.filter = ''; img.style.transform = 'translate3d(0,0,0)';
  img.style.opacity = '1';
}
/* ===== 仪式 3：剪碎飘海（v8：70 片改 tile + 单 rAF 主循环 + 对象池，禁止逐片 WAAPI）===== */
async function seaAnimation(img){
  const stage = $('#reviewStage');
  const stageRect = stage.getBoundingClientRect();
  const layer = $('#ritualLayer'); layer.innerHTML = '';
  img.style.transition = 'none'; img.style.opacity = '1'; img.style.transform = 'translate3d(0,0,0)'; img.style.filter = '';
  const glow = document.createElement('div');
  glow.className = 'sea-glow'; glow.style.opacity = '0';
  layer.appendChild(glow);
  const { tiles, tw, th } = _makeTiles(img, 7, 10);
  const els = [], factors = [];
  for(let i = 0; i < tiles.length; i++){
    const d = document.createElement('div');
    d.className = 'sea-piece';
    d.style.left = ((i % 7) * tw) + 'px';
    d.style.top = (Math.floor(i / 7) * th) + 'px';
    d.style.width = tw + 'px';
    d.style.height = th + 'px';
    d.appendChild(tiles[i]);
    tiles[i].style.width = tw + 'px';
    tiles[i].style.height = th + 'px';
    tiles[i].style.display = 'block';
    layer.appendChild(d);
    els.push(d);
    const px = (i % 7) * tw, py = Math.floor(i / 7) * th;
    factors.push({
      dx: (stageRect.width / 2 - px) * 0.9 + ((i * 13) % 80) - 40,
      dy: (-py) * 0.55 - 30,
      rot: ((i * 53) % 220) - 110,
      scale: 0.22 + (i % 5) * 0.05,
      wobble: Math.sin(i * 1.7) * 34,
      delay: Math.floor(i / 7) * 0.06
    });
  }
  img.style.opacity = '0';
  await _rafAnim(1400, t=>{
    glow.style.opacity = t < 0.35 ? String(t / 0.35) : String(Math.max(0, 1 - (t - 0.35) / 0.65));
    for(let i = 0; i < els.length; i++){
      const f = factors[i];
      const lt = Math.max(0, Math.min(1, (t - f.delay) / (1 - f.delay)));
      const e = 1 - Math.pow(1 - lt, 2);
      const el = els[i];
      el.style.transform = `translate3d(${((f.dx * e + Math.sin(lt * 6 + i) * f.wobble * e).toFixed(1))}px, ${(f.dy * e).toFixed(1)}px, 0) rotate(${(f.rot * e).toFixed(1)}deg) scale(${(1 - (1 - f.scale) * e).toFixed(2)})`;
      el.style.opacity = String(1 - Math.max(0, (lt - 0.68) / 0.32));
    }
  });
  layer.innerHTML = '';
  img.style.opacity = '1'; img.style.transform = 'translate3d(0,0,0)';
}
/* 灰烬：对象池 46 粒，单 rAF，不新建 Canvas/Image 逐帧 */
function ashParticles(stageRect, W, H, totalMs){
  return new Promise(res=>{
    const cv = $('#ashCanvas');
    if(!cv.getContext){ setTimeout(res, totalMs); return; }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pool = [];
    for(let i = 0; i < 46; i++){
      pool.push({
        x: W * 0.15 + Math.random() * W * 0.7,
        y: H * 0.65 + Math.random() * H * 0.32,
        vx: (Math.random() - 0.5) * 1.2, vy: -(0.8 + Math.random() * 1.8),
        r: 1 + Math.random() * 2.6, life: 0, max: 50 + Math.random() * 35,
        hue: Math.random() < .45 ? '255,' + Math.floor(120 + Math.random() * 70) + ',20' : '60,55,45'
      });
    }
    const start = performance.now();
    function frame(now){
      ctx.clearRect(0, 0, W, H);
      let alive = false;
      for(const q of pool){
        q.life++; q.x += q.vx; q.y += q.vy; q.vy -= 0.01;
        const fade = Math.max(0, 1 - q.life / q.max);
        if(fade > 0){
          alive = true;
          ctx.beginPath();
          ctx.arc(q.x, q.y, q.r * fade + 0.4, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${q.hue},${(0.8 * fade).toFixed(3)})`;
          ctx.fill();
        }
      }
      if(alive && now - start < totalMs + 600) requestAnimationFrame(frame);
      else { ctx.clearRect(0, 0, W, H); res(); }
    }
    requestAnimationFrame(frame);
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
  const names = { shredder:'碎纸机 · 变条卷曲', burn:'火烧 · 点火焦边', sea:'飘海 · 剪碎飘走', shred:'粉碎 · 碎粒散开' };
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
