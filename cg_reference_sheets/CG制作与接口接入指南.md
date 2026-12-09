# 鹰翼破阵 · 3D 模型三维参考图 & CG 剧情动画接入指南

## 一、全套高清三维参考图清单（可直接喂给视频/CG 工具保持角色与场景一致性）

| 文件名 | 内容 | 视角说明 |
|---|---|---|
| `01_achen_cavalry_turnaround.png` | **阿晨 · 鹰翼破阵骑**（骑手 + 一体化装甲战马 + 精钢骑枪） | 正视图 / 左侧视图 / 背视图 / 3/4 冲锋透视（2400×960） |
| `02_ryan_shieldbearer_turnaround.png` | **雷恩 · 王室重盾卫**（全盔 + 金披风 + 矩形大盾 + 单手剑） | 正视图 / 左侧视图 / 背视图 / 3/4 举盾透视（2400×960） |
| `03_aileen_archer_turnaround.png` | **艾琳 · 高地游侠弓手**（绿兜帽斗篷 + 游侠反曲长弓 + 箭袋） | 正视图 / 左侧视图 / 背视图 / 3/4 搭箭拉弓姿态（2400×960） |
| `04_enemies_skeleton_legion_turnaround.png` | **谷口骸骨守军全员**（铁甲骸卫 / 骸骨弩手 / 裂斧骸兵 / 暗咒祭司） | 4 兵种 3/4 实装武器高清棚拍视图（2400×960） |
| `05_battlefield_3d_overview_clean.png` | **鹰翼谷口连续 3D 战场全景**（无 UI 干净画面） | 主战术斜俯视角（1600×900） |
| `06_battlefield_3d_hero_angle_clean.png` | **谷口交锋英雄机位**（无 UI 干净画面） | 旋转侧角近景构图（1600×900） |

> 如需在浏览器中自行调整角度或更换姿势，可直接访问 `http://127.0.0.1:8765/studio_turnaround.html`。

---

## 二、沉浸式 CG 剧情播放接口（零改代码即插即用）

本项目已内置 `src/cutscenePlayer.js` 电影宽银幕播放器与 `assets/cg/manifest.json` 配置文件，预留 **4 个剧情触发节点**：

1. **`intro`（序章 · 谷口伏击）**：玩家点击战前军令「⚔ 领命出征」后自动触发，播完淡入 3D 战场并启动战乐。
2. **`bond_ult`（羁绊合击 · 铁砧破阵杀）**：阿晨与雷恩发动合击大招时触发，可无缝替换或衔接默认合击横幅。
3. **`victory`（终章 · 破阵凯旋）**：全歼敌军后、弹出胜利结算羊皮纸前自动触发。
4. **`defeat`（战线失守）**：全员退场弹出战败结算前自动触发。

### 接入方式 A：零代码热预览（适合边做 CG 边在 Demo 里看效果）
1. 打开游戏底部工具栏的 **「🎬 剧情CG」** 按钮；
2. 点击任意槽位旁的 **「📂 导入本地MP4」**，选中你导出的 `.mp4` / `.webm` 视频；
3. 点击 **「▶ 预览播放」** 即可立刻看到宽银幕黑边、同步字幕、BGM 自动静音与 `[Esc] 跳过` 效果。

### 接入方式 B：正式打包写入项目（永久生效）
1. 将制作完成的视频放入 `assets/cg/` 目录（例如 `assets/cg/intro_cg.mp4`）；
2. 打开 `assets/cg/manifest.json`，将对应槽位的 `"enabled"` 改为 `true`，按需调整 `"src"` 与 `"subtitles"` 时间轴：
```json
"intro": {
  "title": "序章 · 谷口伏击",
  "enabled": true,
  "type": "video",
  "src": "/assets/cg/intro_cg.mp4",
  "skippable": true,
  "playOnce": true,
  "subtitles": [
    { "start": 0.6, "end": 4.2, "speaker": "旁白", "text": "暮色漫过鹰翼谷口……" }
  ]
}
```
3. 刷新页面即可在对应剧情节点自动触发。

### 接入方式 C：程序化 JS API & 自定义事件
```js
// 手动播放任意槽位（force: true 可强制播放未启用或已播过的槽位）
await window.__TACTICS_DEMO__.cutscene.play('intro', { force: true });

// 运行时动态注册新剧情槽位
window.__TACTICS_DEMO__.cutscene.register('mid_boss', {
  title: '援军降临',
  enabled: true,
  type: 'video',
  src: '/assets/cg/mid_boss.mp4',
  subtitles: [{ start: 0.5, end: 3.5, speaker: '阿晨', text: '稳住阵型！' }]
});

// 监听开始 / 结束事件
window.addEventListener('tactics:cutscene:start', (e) => console.log('CG start:', e.detail));
window.addEventListener('tactics:cutscene:end',   (e) => console.log('CG end:', e.detail));
```
