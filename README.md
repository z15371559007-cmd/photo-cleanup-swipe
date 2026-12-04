# SwipePick · 快速整理照片

滑动审图，快速清相册。灵感来自 CleanSweep、PhotoSwipe、CleanPhotos 等开源项目，雾绿 + 荧光绿胶囊风，手机优先网页版（PWA 风格），可直接部署到 GitHub Pages。

## 功能

- 主页：相册统计、黑胶囊「开始审图」、最近照片网格、导入自己的图
- 审图：全屏裸图无 UI，操作时才闪胶囊
  - 左滑 / 右滑：上一张 / 下一张
  - 上滑：收藏（白色胶囊）
  - 下滑：删除（红色胶囊 + 删除仪式动画，见下）
- 待删除：胶囊切换「放入回收站 / 直接删除」，网格确认、清空、全部恢复
- 设置：删除仪式滤镜条（碎纸机/火烧/飘海/粉碎）、删除方式、滑动灵敏度（40–140px）、减少动效、新图优先排序、重置
- 撤销：每次手势后弹出小胶囊，可撤销上一步
- 本轮统计：已删 / 已收 / 已保留

## 本地运行

不用构建，静态站：

```bash
cd photo-cleanup-swipe
python3 -m http.server 8000
# 打开 http://localhost:8000
```

或

```bash
npx serve .
```

## 部署到 GitHub Pages

仓库已设为公开并推送到 `main`，在 Settings → Pages 选 `main / (root)` 即可；
本仓库也包含 `gh-pages` 分支可直接出站。

## 借鉴过的开源项目

| 项目 | stars/协议 | 借鉴点 |
|---|---|---|
| [CleanSweep](https://github.com/loopotto/CleanSweep) | ★156 GPL-3.0 Kotlin | Tinder 式滑动、撤销、重复找相似、设置灵敏度 |
| [PhotoSwipe](https://github.com/Leonxlnx/image-sorter-app) | ★21 MIT Kotlin | 四向滑动、会话统计、日期筛选、离线隐私 |
| [CleanPhotos](https://github.com/winterszhangdong/cleanphotos) | Apache-2.0 | 上滑收藏、下滑进回收站、按天分组、撤销 |
| [Cleanify](https://github.com/mini-page/Cleanify) | GPL-3.0 | 待变更汇总页、直接删与回收站可切 |
| [SwipePix](https://github.com/heyvinay-lab/SwipePix) | MIT | 30 天系统回收站、批量多选 |

**决定加的**：撤销、会话统计、删除方式可切、灵敏度设置、导入自图
**决定不加的**：重复图 AI 检测、视频转图、跨设备同步——网页版做不到且违背“本地不上传”，留给原生端后续迭代。

## 手势与动画

触摸/指针拖动 → 倾斜跟手 → 超阈值触发；下滑走 6×8 碎片粒子飞散淡出（`shredAnimation`）。

v2（2026-12）：拖动全程 `requestAnimationFrame` + `translate3d/rotate/scale` GPU 合成，`touch-action:none` 防滚动回弹，速度甩动（fling）+ `cubic-bezier(.34,1.56,.64,1)` overshoot 回弹，下一张卡片随偏移 scale 放大，胶囊随偏移渐显。Demo 图换成 Picsum 固定不同 ID 的 20 张（`picsum.photos/id/<id>/600/900`，已逐张验 MD5 互不相同），进入审图前预加载+解码，失败走带编号备用图；旧 `swipepick_v1` 本地数据会自动迁到 v2 并换新图。

## License

MIT

## 删除仪式（四种可切）

在设置页或待删除页，点拍照滤镜式胶囊条切仪式，下滑删除时只播选中的一种，平时仍全屏无 UI：

| 仪式 | 触发 | 动作 |
|---|---|---|
| 🖥️ 碎纸机 | 设置/待删除页点「碎纸机」→ 审图下滑 | 照片滑向底部黑色槽口吸入压扁，撕成 9 条纸屑旋转掉落 |
| 🔥 火烧 | 点「火烧」→ 下滑 | 火柴划一下，火苗从底部往上窜，照片焦黑卷边 + 灰烬上升，烧完消失 |
| 🌊 飘海 | 点「飘海」→ 下滑 | 照片剪成 7×10 小碎片，碎片随海风起伏往画面远处海面飘走淡出，蓝绿海风感 |
| ✨ 粉碎 | 点「粉碎」→ 下滑（默认） | 现有 6×8 碎粒粉碎飞散淡出（iOS 式） |

另保留「放入回收站 / 直接删除」切换不变。手势丝滑（rAF + fling + overshoot）和 20 张互不重复图不变。
