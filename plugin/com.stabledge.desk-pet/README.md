# 桌宠（com.stabledge.desk-pet）

官方桌宠插件：桌面右下角一个无框、透明、置顶的小窗，里面站着你自己设计的角色。
形象直接搬的团队页角色的「外观」设计（`src/features/agent-team/AppearanceDesigner.tsx` 及同目录相关文件），画法、配色、线宽、表情包都和团队页一样，只用扁平 SVG。
插件只用现有能力（manifest schema v3、窗口 SDK、`storage.kv`、`agent.lite`），全部是原生 JS，不需要构建，也不改宿主代码。

## 怎么打开

- 从「能力」或插件菜单打开：在主窗口里的「能力」选择器或插件菜单选「桌宠」。窗口声明了 `launch: "window"`，会直接打开桌宠小窗。

## 怎么玩

- **第一次打开**：会弹出「设计我的形象」。可以挑官方预设，也可以自己搭配形状、颜色、眼睛和嘴巴，或者点「随机」。底部一排是它干活时的表情。点「就它了」后还要再确认一次，确认后形象就定下来了。
- **桌宠形态下**：
  - 待机：会眨眼、呼吸，眼珠跟着鼠标转；30 秒没人理就打瞌睡（眯眼，飘 z）。
  - 单击：它会弹一下，随机换一个闲时动作（喝水、玩手机、摸鱼，或者回到自己的脸）。
  - 按住拖动：移动整个窗口。
  - 鼠标悬停：冒一句话，右上角出现小 ✕，点 ✕ 关闭。
- **右键菜单**：
  - 「问它一句」：只在有 `agent.lite` 能力并且已授权时出现。
  - 「安静一会儿 / 恢复说话」：开启后它不再冒话、不打瞌睡；Agent 的回复照样显示。
  - 「重新设计形象」：要先确认一次。在设计界面点「取消」会恢复原来的样子。
  - 「关闭桌宠」。
- **减少动态效果**：系统开了「减少动态效果」时，所有 CSS 动画、过渡和 SVG 小动作都会关掉，单击也不会弹跳。

## 和 Agent 联动（agent.lite）

「问它一句」以用户的名义发一轮 Agent Lite 对话。第一次会新开一条叫「桌宠」的对话，之后都接着这条问；这条对话被删掉的话，会自动新开一条重发一次。桌宠根据 `agent.lite.run` 事件换表情：

| 阶段 | 表情 | 气泡 |
|---|---|---|
| `queued` / `started` | 想思路 | — |
| `tool`（`status: started`） | 专注（端着 iPad） | — |
| `tool`（结束或失败） | 想思路 | — |
| `waiting` | 有新消息 | 「需要你去主窗口处理」（一直显示） |
| `completed` | 快好了 | 回复的前 48 个字（气泡最多 4 行，放在角色上方；显示时藏起头顶道具） |
| `failed` / `rejected` | 离开 | 「哎呀，没问成」 |
| `stopped` | 恢复原样 | 收起 |

点气泡会调用 `agent.lite.reveal(threadId)`，在主窗口打开这条对话。这个调用必须在用户点击里同步发起。

**能力边界**：`agent.lite.run` 只发给发起它的界面实例，`threads.list` 也只列本插件建的对话。所以桌宠**只对自己问的那几句有反应**，感知不到用户在主窗口里的普通对话。`send` 要等宿主受理才返回，最长约 90 秒，期间插件不会自己超时重发。主窗口不可用时 `send` 报 `PLUGIN_AGENT_LITE_UNAVAILABLE`，这时桌宠会提示先打开 StablEdge。

## 权限

| 权限 | 必需 | 用途 |
|---|---|---|
| `ui.window` | 是 | 打开桌宠小窗、切换布局、拖动、关闭 |
| `storage.kv` | 是 | 保存形象存档和问话对话 id |
| `ui.window.transparent` | 否 | 透明背景；没给就退回主题底色加圆角 |
| `ui.window.always_on_top` | 否 | 窗口置顶 |
| `agent.lite` | 否 | 「问它一句」；没给就不显示这个入口 |

不申请 `ui.window.position`：窗口位置由宿主按 `position: bottom_right` 和 `remember_bounds` 管理。

## 窗口与布局

窗口 `pet` 有三个布局，都锚定右下角：`pet` 180×200（平时）、`menu` 380×260（右键菜单放在桌宠左边）、`setup` 460×520（设计界面，高度贴合内容：在 Edge 实测卡片内容 501px，加上下各 8px 透明边，再留 3px 余量）。
布局以 `window.capabilities()` 的结果为准：不支持某个布局或切换失败时，就按当前尺寸摆，菜单和设计卡片直接盖在小窗里，可以滚动，不报错。
无框透明窗口里，插件自己画的东西以外都是全透明的。只有设计卡片和菜单卡片铺主题底色；透明没生效时，整页铺主题底色（`--se-surface-elevated`）加圆角，不会露出黑底。

## 本地存储（storage.kv）

| 键 | 内容 |
|---|---|
| `desk_pet_profile_v1` | `{ version: 1, appearance: { shape, color, eyes, mouth }, locked_at, quiet }` |
| `desk_pet_thread_v1` | `{ thread_id }`：「问它一句」续用的对话 |

读取失败、没有数据、结构不对，都当作没有存档，直接回到设计界面。部件 id 不认识时回落到第一个选项（圆形 / 粉色 / 闭眼 / 无嘴），和团队页一致。

## 代码结构（`payload/ui/`）

| 文件 | 职责 |
|---|---|
| `constants.js` | 全部常量（存储键、事件名、布局、时长、类名） |
| `strings.js` | 中文兜底文案与 `t()`；正式文案在 `payload/i18n/*.json` |
| `role-data.js` | 从团队页角色的「外观」设计（`src/features/agent-team/AppearanceDesigner.tsx`）搬来的形象数据（文件头注明来源） |
| `render.js` / `props.js` | 扁平 SVG 渲染器与表情包道具。以后加别的渲染器（比如 3D），只要实现同样的 `renderPet(appearance, options)` |
| `storage.js` | 存档校验、读写 |
| `designer.js` | 「设计我的形象」 |
| `menu.js` | 右键菜单、重新设计确认、问话输入 |
| `ask.js` | agent.lite 发送与运行事件 → 表情 |
| `pet.js` | 待机行为与交互 |
| `app.js` | 总控：模式切换、布局、透明降级、减少动态效果 |

测试：`tests/desk-pet.test.js`（vitest + jsdom，风格与 perf-monitor 一致）。

## 已知降级

- 只能从「能力」或插件菜单打开，不提供个人信息条（头像菜单）入口。
- 图标按打包门禁（`scripts/plugin-icon-gate.mjs`）做成 200×200 PNG。
- 源码目录里的 `files` 是 payload 各文件的 sha256（宿主要求有窗口入口时 `files` 不能为空），改了 payload 要重新计算；`publisher_key_id` 和 `signature` 不写，交给 `scripts/package-plugin.mjs` 打包时填写。
- 感知不到普通对话，只对自己发起的问话有反应。
- Studio 预览里没有 `window.*` 和 `agent.lite`，拖动、布局切换、问话要装到桌面端里试。
