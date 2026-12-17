# 独立窗口与出现位置

插件需要出现在侧栏面板以外的位置（独立窗口、悬浮小球、一级导航整页、个人信息条、按扩展名
打开的编辑器）时读取本分册。`minimum_app_version` 写 `"0.4.5"`（见 `manifest.md`「版本范围与要点」）。

本分册的写法都是 `plugin.json` 源码清单：`files` 写 `{}`、不写签名字段，由 `plugin_pack`
重建哈希并决定签名。目录与文件由插件创建模式在用户工作区现场生成，不依赖任何外部模板。

## 1. 出现位置总览

| 位置 | Manifest 字段 | 内容来自 | 上限 | 需要的权限 |
| --- | --- | --- | --- | --- |
| 侧栏 / 编辑区面板 | `contributions.workspaces[]` | 自身 `entrypoint` | 16 | 无（按能力另申请） |
| 独立窗口 / 悬浮窗 | `contributions.windows[]` | 引用的 workspace | 8 | `ui.window`（敏感项另申请） |
| 一级导航整页 | `contributions.pages[]` | 引用的 workspace | 1 | 无 |
| 个人信息条项 | `contributions.profile_items[]` | 宿主原生渲染，不嵌 iframe | 2 | 无 |
| 编辑器（按扩展名） | `contributions.editors[]` | 引用的 workspace | 8 | 无；写回文件需 `editor.write_document` |

共同规则：

- 窗口、整页、编辑器**不自带页面**，都引用一个已声明的 `workspaces[].id`，加载它的
  `entrypoint`，并继承这个 workspace 的全部授权。
- **被普通单实例窗口引用的 workspace 默认没有面板**：用户点插件入口直接打开那个窗口（下文叫它**入口窗口**）。
  要让面板和窗口并存，窗口必须写 `launch: "panel"`，规则见 2.1。并存时同一份 HTML 被面板和窗口共用，
  看 `ready()` 返回值里有没有 `initial_context.window_handle` 来判断自己是不是跑在窗口里。
- 每个数组内 `id` 唯一，取值规则同其它贡献（2–48 位、小写字母开头的 `[a-z0-9_-]`）。
- 面板、窗口、整页、编辑器里的插件页面都是 sandbox iframe：同一套 CSP、Bridge、nonce 与限流，插件拿不到
  原生窗口句柄、Tauri API 或宿主 DOM。信息条项由宿主自己画，没有插件页面；网页窗口（第 14 节）里是宿主打开的
  外部网页，不是插件页面。
- 四个新数组都可省略；省略或空数组不会改变旧包的签名字节。

## 2. `windows[]` 写法与取值边界

```json
{
  "id": "main_window",
  "title": "任务看板",
  "workspace": "main",
  "chrome": "app",
  "resizable": true,
  "taskbar": true,
  "always_on_top": false,
  "transparent": false,
  "shadow": true,
  "size": { "width": 720, "height": 520 },
  "min_size": { "width": 480, "height": 360 },
  "max_size": { "width": 1600, "height": 1200 },
  "position": "cascade",
  "remember_bounds": true,
  "single_instance": true
}
```

| 字段 | 必填 | 默认 | 规则 |
| --- | --- | --- | --- |
| `id` | 是 | — | 本数组内唯一；`window.open(id)` 用它 |
| `title` | 是 | — | 1–80 字，只是标题**后半段**（见第 3 节前缀规则） |
| `workspace` | 是 | — | 必须是已声明的 `workspaces[].id` |
| `chrome` | 否 | `"app"` | `app` / `none` / `system`，见第 3 节 |
| `resizable` | 否 | `true` | |
| `taskbar` | 否 | `true` | `false` 需要 `ui.window.hide_taskbar` |
| `always_on_top` | 否 | `false` | `true` 需要 `ui.window.always_on_top` |
| `transparent` | 否 | `false` | `true` 必须同时 `chrome: "none"`，并申请 `ui.window.transparent` |
| `shadow` | 否 | `true` | 只对 `chrome: "none"` 有效；`app` / `system` 始终有阴影；透明实际生效时宿主强制关掉阴影 |
| `size` | 是 | — | 逻辑像素 `{ width, height }` |
| `min_size` / `max_size` | 否 | 外壳下限 / 3840 | 声明了就必须 `min_size ≤ size ≤ max_size`；省略 `min_size` 时取外壳下限（`none` 48，其余 120） |
| `position` | 否 | `"cascade"` | 只接受预设值，见第 4 节 |
| `remember_bounds` | 否 | `true` | 重开时恢复上次位置与尺寸（宿主记忆，越界则回退 `position`）；会切布局的窗口见 11.2 |
| `single_instance` | 否 | `true` | 已打开时 `open` 只聚焦并返回旧句柄 |
| `launch` | 否 | `"workspace"` | 决定被引用的 workspace 还有没有面板。不写（或写 `"workspace"`）：单实例、非网页的窗口会成为入口窗口，workspace **不再有面板**；`"window"`：指定本窗口为入口窗口；`"panel"`：保留面板。见 2.1 |
| `layouts` | 否 | `[]` | 最多 8 个 `{ id, size, anchor }`，经 `window.setLayout` 切换 |
| `open_on_startup` | 否 | `false` | 只用来在安装时预选「常驻」，随不随启动打开由用户决定，见 2.2；不需要为它申请权限 |
| `content` | 否 | — | 写了就是网页窗口，见第 14 节 |

尺寸边界（安装校验强制）：

- `chrome: "none"` 时 `size`、`min_size`、`max_size`、`layouts[].size` 的宽高都在
  **48–3840**；`app` / `system` 在 **120–3840**。
- `layouts[].size` 同样必须落在声明的 `min_size` / `max_size` 之间。悬浮小球这类窗口要把
  `min_size` 声明得足够小（小球 64×64 就写 `min_size: 64×64`），运行时不会替你放宽。
- `anchor` 取 `center`、`top_left`、`top_right`、`bottom_left`、`bottom_right`：切换布局时
  这个角保持不动，越出屏幕由宿主校正（已知限制见 11.2）。
- 运行时再把尺寸夹紧到所在显示器的工作区，窗口不能覆盖全屏。

### 2.1 `launch`：入口窗口，以及这个 workspace 还有没有面板

宿主对每个 workspace 单独判断它有没有**入口窗口**。有入口窗口的 workspace **没有面板**：它只作授权与
生命周期的锚点，任何路径都不把它渲染成侧栏 / 编辑区面板，用户点插件入口直接打开入口窗口。
（宿主代码和方案文档把它叫作插件的「主窗口」。本手册里「主窗口」专指 StablEdge 应用自己的主窗口，
见 8.1、13.5，两者不要混。）

判定只看引用这个 workspace 的窗口，按下面的顺序，命中一条就停：

1. 有窗口写 `launch: "window"`：它是入口窗口。
2. 否则，有窗口写 `launch: "panel"`：保留面板，没有入口窗口。
3. 否则，清单顺序里第一个单实例（没写 `single_instance: false`）且没有 `content` 的窗口是入口窗口。
4. 都不满足（引用它的只有多实例窗口或网页窗口，或没有窗口引用它）：普通面板，没有入口窗口。

不写 `launch` 和写 `launch: "workspace"` 完全等价，都走第 3 条。**所以给一个 workspace 配了普通的
单实例窗口而什么都不写，这个 workspace 的面板就没有了。** 动手前先定形态：

| 想要的形态 | 写法 |
| --- | --- |
| 外置窗口插件：入口直接开窗，不要面板（悬浮球、桌宠、独立工具窗） | 一个 workspace 加一个窗口，不写 `launch`。同一个 workspace 被多个窗口引用时，给入口窗口写 `launch: "window"`，不要靠清单顺序 |
| 面板为主，窗口由面板里的按钮打开 | 引用这个 workspace 的窗口写 `launch: "panel"` |

有入口窗口时：

- 宿主里由用户点击的插件入口（输入框上方的「能力」、标题栏插件菜单、输入框里的「/」菜单、指向这个
  workspace 的顶栏项）都直接打开入口窗口；窗口已开着时只聚焦，不开第二个。
- 宿主入口只开入口窗口。同一插件的其他窗口只能由插件自己在用户手势里 `window.open`（8.1）。
- Agent 或宿主发起的打开（`plugin_workspace` 的 `open` 等非用户点击）不会开窗，也不会出面板，只记日志。
  开窗必须来自用户手势，例外只有两个，都由宿主执行：用户点「安装并启用」后打开一次，以及用户选了
  「常驻」时随应用启动打开（2.2）。
- 入口开窗失败时**不会退回面板**：例如 `ui.window` 是可选权限而用户没授予，入口点了没有任何反应，宿主只记
  一条警告。有入口窗口的插件把 `ui.window` 写成 `optional: false`。
- Agent 读不到这个 workspace 的界面状态，也不能让它执行动作：窗口里不能发布快照、收不到 Agent 动作
  （13.5），而它又没有面板。要让 Agent 用上这类插件，给它配 Worker 和包内 Skill，Agent 经无界面绑定调
  Worker（`agent-interactions.md` 第 11 节）；需要 Agent 读界面、操作界面，就写 `launch: "panel"` 保留面板。
- 入口窗口只取代面板。`pages[]` 和 `editors[]` 引用同一个 workspace 时照常显示，结果是导航里的整页（或
  编辑器标签）和入口窗口加载同一个入口页面。两处要显示不同内容，就给整页或编辑器单独声明一个 workspace。

一个插件声明了多个 workspace 时，各入口的取法不一样：

| 入口 | 显示什么 |
| --- | --- |
| 输入框上方的「能力」、标题栏插件菜单 | 每个可用的 workspace 各一项：有入口窗口的开窗，其余开面板 |
| 输入框里的「/」菜单 | 每个插件只有一项，取清单顺序里第一个可用的 workspace |
| 顶栏项（`topbar_items[]`） | 它自己 `workspace` 字段指的那个 |

所以面板 workspace 和带入口窗口的 workspace 并存时，把希望用户从「/」菜单打开的那个放在 `workspaces[]`
第一个；另外两类入口不受顺序影响。

约束（安装校验强制，message 见第 9 节）：

- `launch: "window"` 必须同时是单实例：不能写 `single_instance: false`。
- 同一个 workspace 最多一个窗口写 `launch: "window"`。
- 同一个 workspace 不能既有 `launch: "window"` 又有 `launch: "panel"`。`panel` 可以写在多个窗口上，不要求
  单实例。

验证：

- 已经发出去的包也按这套规则判定：没写 `launch`、又有符合第 3 条窗口的插件没有面板，入口直接开窗。要保留面板，
  加 `launch: "panel"` 后提高 `version` 重新打包。
- 创作模式预览只把清单里第一个 workspace 当面板渲染，不做入口窗口判定，`window.*` 调用一律被拒。入口窗口、
  启动方式、窗口外观都要用 `plugin_pack` 打出包、正式安装后验证。

外置窗口插件（不写 `launch` 也是同样的结果，这里显式写出）：

```json
{
  "id": "float_clock",
  "title": "浮窗时钟",
  "workspace": "float_ui",
  "launch": "window",
  "chrome": "none",
  "transparent": true,
  "size": { "width": 220, "height": 96 }
}
```

保留面板、窗口由面板里的按钮打开：

```json
{
  "id": "board",
  "title": "看板",
  "workspace": "main",
  "launch": "panel",
  "size": { "width": 720, "height": 520 }
}
```

### 2.2 随应用启动打开：「常驻 / 手动」由用户选

入口窗口（2.1）要不要随应用启动打开，由用户决定。这个设置存在宿主里、按账号保存，插件读不到也改不了：

- **安装确认页**：插件有入口窗口时出现「启动方式」，「常驻」是随应用启动自动打开，「手动」是用户自己从入口
  点开。首次安装预选「手动」；覆盖安装沿用用户当前的选择。
- **装好以后**：用户可以在插件详情里改。把已启用的插件改成「常驻」时宿主当场打开入口窗口。
- **装完先打开一次**：用户点「安装并启用」且启用成功后，宿主立刻把入口窗口打开一次，与选了哪种启动方式无关。
  只点「安装」不会打开。

没有入口窗口的插件没有这个选项，它的窗口不会随启动打开。「启动方式」是整个插件一个选项：插件有多个入口
窗口（多个 workspace 各有一个）时，上面说的「打开」都是把它们全部打开，任何一个写了
`open_on_startup: true` 就预选「常驻」。

`open_on_startup` 只有一个作用：写在**入口窗口**上且为 `true` 时，首次安装的「启动方式」预选「常驻」，
用户仍然可以改回「手动」。写在其他窗口上不起作用。

`open_on_startup` 和 `ui.window.autostart` 权限之间没有成对要求，安装校验不检查两者的关系：窗口写
`"open_on_startup": true` 不用申请这项权限；清单有窗口时，申请了 `ui.window.autostart` 但没有任何窗口写
`open_on_startup` 也照样安装。新插件不用申请它：它不出现在安装确认页和插件详情的权限列表里，授没授予都
不影响随启动打开。它仍算窗口权限，清单里没有 `windows[]` 却申请它会拒装（见第 5 节）。

用户选了「常驻」时，宿主什么时候打开入口窗口：

- 用户登录完成、账号数据就绪后打开一次；没登录不开，切换账号后按新账号的设置重新判断。
- 条件是插件已启用、`ui.window` 已授予。`web_any` 网页窗口不会自动打开。
- 用户在本次运行里手动关过入口窗口，这次运行就不再自动拉起，下次启动应用照常打开。插件自己调 `close`
  关掉的不算。
- 用户停用后重新点「启用」，入口窗口会再打开，不受上一条影响。
- 随启动和随启用打开的窗口不抢焦点。
- 打开失败只记日志，插件收不到错误。

除此之外插件不能自己开窗：`window.open` 仍然必须来自用户手势。交付说明里不要承诺「开机自动出现」，
写成「安装时选『常驻』就会随应用启动打开」。

## 3. 外壳 `chrome`

| 值 | 外观 | 插件负责 | 宿主保留 |
| --- | --- | --- | --- |
| `app`（默认） | 应用统一自绘标题栏，与「新建窗口」一致 | 标题栏以下的内容 | 拖动、缩放、最小化、最大化、关闭 |
| `none` | 无边框，整窗像素交给插件 | 拖拽区、布局、关闭入口之外的全部外观 | 右上角 20×20 关闭角标热区 |
| `system` | 操作系统原生标题栏 | 标题栏以下的内容 | 原生标题栏与窗口按钮 |

- **标题前缀**：三种外壳在标题栏、任务栏、插件窗口列表里显示的标题都是
  「插件名 · `title`」。前缀由宿主强制添加，插件通过 `title` 或 `window.setTitle` 只能改
  后半段，不能去掉或伪造前缀。插件名本身要过保留名单（第 9 节），防止前缀冒充系统。
  - 插件名取清单根级的 `display_name`，没写才用 `name`。
  - 后半段显示前宿主会去掉控制字符、零宽字符和文字方向控制符，去掉首尾空白，再截到 80 个字符；去完是空的就只显示插件名。
- `none` 外壳的右上角 20×20 是宿主热区，盖在 iframe 之上，插件既收不到这块的点击也不能
  遮挡它。鼠标在热区里停 300 ms 后才显示关闭角标（红底的 ×），显示出来以前点这块没有反应。
  不要把自己的按钮放在这个角上。
- `none` 外壳没有标题栏可拖，必须自己标出拖拽区（第 8.3 节）。

## 4. 位置 `position`

预设值：

| 值 | 打开位置 |
| --- | --- |
| `cascade`（默认） | 相对打开它的宿主窗口（主窗口或工作区窗口）向右下偏移 32 逻辑像素 |
| `center` | 所在显示器工作区居中 |
| `top_left` / `top_right` / `bottom_left` / `bottom_right` | 工作区对应角，离边 16 逻辑像素 |

- `cascade` 参照的是宿主窗口，不是插件窗口：从插件窗口里再开一个窗口，参照的仍是前一个窗口当初的那个宿主窗口；
  随应用启动打开的窗口参照主窗口；参照的窗口已经不在时居中。
- manifest 不接受绝对屏幕坐标。`remember_bounds: true` 时用户拖过的位置由宿主记住，
  插件不需要也不应该自己保存坐标。记住的位置只有在窗口中心还落在某块显示器的工作区里时才用，否则按预设重新摆；
  记住的尺寸不会小于 `min_size`；窗口最小化或最大化时的位置不记。
- **只想「每次打开都回到固定角落」时，不要申请 `ui.window.position`**：写
  `"remember_bounds": false` 加预设 `position`（如 `bottom_right`），需要切尺寸时再给
  `layouts[].anchor` 写同一个角。这样每次打开都按预设重新摆位，没有任何角标。
- **插件自定坐标**（`ui.window.position` 权限）：用 `win.displays()` 与
  `win.setPosition({ x, y, display })`，用法见 13.2。规则：
  - 坐标用逻辑像素加显示器序号；宿主只提供显示器序号与尺寸，**不提供鼠标位置**；
  - 宿主夹紧到可见工作区并限频；
  - **代价：用户授予后，宿主在窗口左上角常驻画一个位置角标**（约 14×14 的图钉，插件无法
    遮挡或隐藏，不接收点击）；应用每次启动后，这个插件第一次开窗时还会显示一次说明。对透明小窗（桌宠、悬浮球）这块
    角标很显眼，确实需要运行时自己算坐标才申请；
  - 用户刚拖动过窗口后的 30 秒内改坐标需要用户激活；
  - 用户可随时撤销该权限；宿主安全弹窗永远在插件窗口之上。

## 5. 权限与降级

| 权限 | 什么时候必须申请 | 未授予时运行时的表现 |
| --- | --- | --- |
| `ui.window` | `windows[]` 非空 | `window.open` 返回 `PLUGIN_WINDOW_PERMISSION_DENIED`；有入口窗口时入口点了没有反应（见 2.1） |
| `ui.window.always_on_top` | 任一窗口 `always_on_top: true` | 降级为不置顶 |
| `ui.window.hide_taskbar` | 任一窗口 `taskbar: false` | 降级为显示任务栏项 |
| `ui.window.transparent` | 任一窗口 `transparent: true` | 降级为不透明：宿主铺主题的浮层底色（不是黑色），Windows 11 / macOS 上由系统切圆角，并在窗口顶部显示一条可关闭的降级提示 |
| `ui.window.position` | 需要插件运行时自定坐标时（授予后窗口常驻位置角标，见第 4 节） | `setPosition` / `displays` 返回 `PLUGIN_WINDOW_PERMISSION_DENIED`，只使用预设位置 |
| `ui.window.autostart` | 不需要申请；清单有窗口时申请了也接受（见 2.2） | 没有影响：随不随启动打开只看用户选的「常驻 / 手动」 |
| `ui.window.web` | 任一窗口 `content.kind: "web_allowlist"`，见第 14 节 | 见第 14 节 |
| `ui.window.web_any` | 任一窗口 `content.kind: "web_any"`，见第 14 节 | 见第 14 节 |
| `editor.write_document` | 编辑器要保存回文件时；申请了就必须有 `mode: "readwrite"` 的编辑器 | 编辑器按只读处理，保存被拒绝 |

```json
"requested_permissions": [
  { "permission": "ui.window", "worker": "host", "optional": false },
  { "permission": "ui.window.transparent", "worker": "host", "optional": true },
  { "permission": "ui.window.always_on_top", "worker": "host", "optional": true },
  { "permission": "ui.window.hide_taskbar", "worker": "host", "optional": true }
]
```

- 上表各项都是 workspace 作用域权限，写 `worker: "host"` 即可，不需要真实 Worker；8 项窗口权限的
  授权记录在被 `windows[]` 引用的 workspace 上。
- 安装校验是双向的：声明了 `windows[]` 却没申请 `ui.window` 拒装；申请了任何 `ui.window*`
  却没有 `windows[]` 同样拒装（死配置）。
- 窗口权限里除 `ui.window` 以外的 7 项都是敏感权限。安装确认页给其中 6 项逐项写风险提示，
  `ui.window.autostart` 不列出（已由「启动方式」取代，见 2.2）。
- 安装确认页把 `ui.window`、`ui.window.transparent`、`ui.window.always_on_top`、
  `ui.window.hide_taskbar`、`ui.window.position` 五项归在「窗口外观」里。其中声明成 `optional: true` 的**默认
  勾选**，用户可以逐项取消；取消过或在插件详情里撤销过的，覆盖安装时不再替用户勾回去。其余可选权限
  （包括网页窗口两项）仍然默认不勾。
- 置顶、隐藏任务栏项、透明三项建议设为 `optional: true`：用户取消也能装。插件必须用
  `window.capabilities()` 读**实际生效**值后降级，而不是假定 manifest 写了就一定生效。
- 透明降级提示盖在窗口顶部（上、左、右各留 8 px），小悬浮窗的内容会被它挡住一部分，用户关掉后
  本次打开内不再出现。给不透明状态做外观时把这一条算进去。
- **透明窗不要自己写 `color-scheme`。** 透明生效时，插件页面的 `color-scheme` 和宿主给 iframe 设的不一致，浏览器就会
  在整个窗口下面铺一层不透明的底（深色主题下接近黑色、直角），看起来像透明没生效。`ready()` 返回后 SDK 会把页面
  根元素的 `color-scheme` 写成宿主当前主题，宿主同步改 iframe，两边一致。所以：不要在 `html` / `:root` 上写
  `color-scheme`（包括 `light dark` 和 `!important`），并尽早 `await ready()`。
- 用户在插件详情里授予或撤销这个插件的**任何一项**可选权限，宿主都会关掉它的所有窗口
  （`closed` 事件的 `reason` 是 `disabled`）并重建界面会话。授予时，关窗前开着的入口窗口由宿主按新授权
  重新打开（不抢焦点）；撤销时不重开。其他窗口都要用户重新打开。
- Win10 专版等平台不支持透明时，即使用户授予了 `ui.window.transparent`，
  `capabilities().transparent` 也是 `false`。

## 6. `pages[]` 与 `profile_items[]`

### 6.1 一级导航整页

```json
"pages": [
  { "id": "board_page", "title": "任务看板", "workspace": "main", "icon": "nav_icon" }
]
```

- 最多 **1** 个；`title` 1–32 字；`workspace` 必须已声明。
- `icon` 可选，是 `contributions.resources[].id`（不是文件路径），资源要进入 `files`。
- 整页渲染引用的 workspace；不需要额外权限。这个 workspace 有入口窗口时整页照常显示（2.1）。
- 整页里能用的方法见 13.6。`ui.setTitle` 改的是页面标题，`ui.close` 回到宿主的对话页。
- 用户可以在设置里隐藏插件的导航入口（按账号记）。应用重启后会回到上次打开的插件页；插件被停用、卸载或
  界面权限被收回时，宿主切回对话页。页面崩溃后显示宿主的占位提示，不会自动重新加载。

### 6.2 个人信息条

```json
"profile_items": [
  {
    "id": "timer_status",
    "label": "专注计时",
    "icon": "nav_icon",
    "menu": [
      { "id": "open_panel", "label": "打开面板", "opens": { "kind": "workspace", "id": "main" } },
      { "id": "open_page", "label": "打开整页", "opens": { "kind": "page", "id": "board_page" } }
    ]
  }
]
```

- 最多 **2** 项；`label` 与菜单项 `label` 都是 1–32 字；`menu` 最多 6 项，菜单项 `id` 唯一。
- `icon` 可选，和 `pages[].icon` 一样必须是 `contributions.resources[].id`，不能写文件路径；写了没声明的 id
  安装失败，message 是 `contributions.profile_items[].icon`（整页对应的是 `contributions.pages[].icon`）。
- `opens.kind` 取 `workspace` / `window` / `page`，`opens.id` 必须指向同一 manifest 里已声明的
  对应项，否则拒装。
- **信息条不提供开窗入口**，窗口统一从宿主的插件入口打开。清单校验仍然接受下面两种菜单项（旧包不必改），
  但宿主显示时直接丢掉，不报错：`opens.kind` 是 `window` 的；`opens.kind` 是 `workspace`、而那个
  workspace 有入口窗口的（2.1）。新写的清单不要再放这两种。
- 菜单项全被丢掉（或本来就没写 `menu`）、又没有状态文字的信息条项不显示；插件用 `setStatus` 写入文字后
  才出现。
- 信息条由宿主原生渲染，**不嵌 iframe**、不能放任意 HTML。动态文字只能用
  `stabledgePlugin.profile?.setStatus(itemId, text)` 更新（第 8.5 节），宿主按纯文本显示。

## 7. `editors[]`（声明）

```json
"editors": [
  {
    "id": "csv_viewer",
    "title": "CSV 预览",
    "workspace": "main",
    "extensions": ["csv", "tsv"],
    "priority": "option",
    "mode": "readonly"
  }
]
```

- 最多 8 个；六个字段都必填；`title` 1–80 字；`extensions` 1–16 个、互不重复、不带点、
  满足 `^[a-z0-9]{1,16}$`。
- `priority`：取 `default` 或 `option`，必填。
  - `default`：该扩展名的默认打开方式候选。会列在「用插件打开？」提示框里，在「打开方式」菜单里
    排在 `option` 前面。
  - `option`：只出现在右键「打开方式」菜单里。不列在提示框里；某扩展名只有 `option` 候选时，
    双击文件不弹提示、按原规则打开。用户已经记住的选择不受 `priority` 影响。
  - 同一档内先按 `plugin_id` 的字典序、再按清单里的声明顺序排列。几个插件都声明了 `default` 时宿主不替用户选，
    提示框里全部列出，由用户点。
  - 插件不能接管内置编辑器已支持的扩展名，两种取值都一样。
- `mode`：`readonly` / `readwrite`。要保存回文件必须声明 `readwrite`，并在
  `requested_permissions` 里申请 `editor.write_document`；申请了该权限却没有 readwrite 编辑器会
  安装失败。
- 什么时候会自动用插件打开：只有「内置不支持」的扩展名——没登记在宿主文件类型表里，或登记为
  不能在应用内打开（如 tif / heic）。这类文件首次打开时，如果有 `priority: "default"` 的候选，
  宿主弹框问用户「用插件打开 / 用默认方式打开」，可记住选择；内置已支持的扩展名（md、csv、png……）插件只出现在右键「打开方式」里。
  没有扩展名、点开头的文件（`.env`）不会交给插件。不能用通配符或空串认领扩展名。
- 下面几种情况不会轮到插件，联调时「双击没弹提示」先对照这几条：
  - 远程（SSH）项目里的文件：不弹提示，「打开方式」菜单里也不列插件；
  - 用户在设置里给这个扩展名指定过打开方式，或者在提示框里记住了「用默认方式打开」；
  - 用户按住 Ctrl（macOS 是 ⌘）点文件：强制用应用内的方式打开；
  - 编辑器引用的 workspace 没有获授 `ui.workspace`：这个编辑器不进候选。
- 用户记住的那个插件被停用或卸载后，按没记住处理，下次打开重新提示。
- 插件编辑器只在编辑器标签里打开，不会出现在临时预览窗里。
- 打开阶段的失败码：插件未启用、没有 `ui.workspace` 能力、编辑器 `id` 未声明或其 `workspace`
  不存在时是 `PLUGIN_EDITOR_UNAVAILABLE`；以上都声明了、但用户没有授予该 `workspace` 的
  `ui.workspace` 权限时是 `PLUGIN_WORKSPACE_PERMISSION_DENIED`（`ui.workspace` 是声明了 workspace 就自带的
  界面权限，不用写进 `requested_permissions`）；文件扩展名（按小写比较）不在该
  编辑器 `extensions[]` 里时是 `PLUGIN_EDITOR_EXTENSION_NOT_DECLARED`。这些都发生在加载插件页面
  之前，插件代码收不到，标签里只显示错误说明和「用内置编辑器打开」按钮；作者能做的是核对
  `editors[]` 与 `workspaces[]` 声明，权限被拒时引导用户到插件详情授予。
- 读取文档（只读）：在编辑器标签里调用
  `const doc = await stabledgePlugin.editor?.readDocument()`，得到
  `{ document: BlobRef, display_name, mode }`；用 `document.src` 取内容。宿主不会给出文件路径。
  `bridge.ready` 的 `initial_context` 含 `editor_id`、`display_name`、`extension`、`mode`。
- 宿主能交给插件的文件有限制，下面的失败都发生在加载插件页面之前，插件代码收不到：
  - `document.media_type` 按文件**内容**定，和扩展名无关。内容是合法 UTF-8 的一律是 `text/plain`（`.md`、`.json`、`.csv`
    也是），要按格式解析就看 `initial_context.extension`；
  - 不是 UTF-8 的按文件头识别，只认 png、jpeg、gif、bmp、webp、avif、wav、mp3、flac、ogg、m4a、pdf、zip、gzip。
    docx、xlsx 这类压缩包格式拿到的是 `application/zip`；
  - 都识别不出（包括 UTF-16 等不是 UTF-8 编码的文本），或者文件是 0 字节：`PLUGIN_EDITOR_DOCUMENT_UNSUPPORTED`；
  - 文件大于 Blob 单项上限（默认 64 MiB，见 `storage-files.md` 第 1 节）：`PLUGIN_WORKSPACE_BLOB_ITEM_TOO_LARGE`；
  - 远程（SSH）文件、不在允许访问范围里的路径、不是普通文件、读不出来：`PLUGIN_EDITOR_PATH_DENIED`。
- 保存（写回，仅 readwrite 且已获授权）：
  `const r = await stabledgePlugin.editor?.saveDocument(content)`（`content` 为字符串或
  Blob，SDK 自动分片），成功得到 `{ saved: true, size_bytes }`。用户在宿主侧保存（工具栏
  「保存」、离开标签时确认框的「保存」）时宿主发事件，用
  `stabledgePlugin.editor?.onSaveRequested(() => save())` 响应；确认框会等这次写回，插件
  15 秒内没写回就留在原标签。焦点在插件里时宿主收不到 Ctrl+S，插件要自己监听 Ctrl+S / ⌘S
  并调用同一个 `save()`。内容有改动时调
  `stabledgePlugin.ui.setDirty(true)` 让标签显示未保存，保存成功后宿主自动清除。
  - 只读编辑器里调 `saveDocument` 或 `ui.setDirty` 都返回 `PLUGIN_EDITOR_WRITE_DENIED`，按 `mode` 分支，只读时不要调。
  - 内容超过 Blob 单项上限时返回 `PLUGIN_WORKSPACE_BLOB_ITEM_TOO_LARGE`，这一次保存整个作废，文件没有被改动。
  - 写回成功后宿主把这次写入记成自己的修改，不会当成「文件被外部修改」而重开会话。
- 编辑器和它引用的 workspace 共用一份 KV 和 Blob（见 `storage-files.md` 第 1 节），编辑器存的草稿面板读得到。文档 Blob
  由宿主在打开时写入、会话结束时删除；编辑器不申请 `storage.blob` 也能读它，Worker 读不到。
- 编辑器标签里能用的方法只有：`ready()`、`editor.readDocument` / `saveDocument` /
  `onSaveRequested`、`ui.setDirty`（仅 readwrite）、KV 的 `storage.get` / `set` / `delete` /
  `getUsage`、`storage.blob.list` / `resolve`，以及 `window.*`、`surface.*`、`profile.setStatus`。其余一律返回
  `PLUGIN_WORKSPACE_PERMISSION_DENIED`，包括 `worker.invoke`、`services.invoke`、`net.fetch`、
  `files.*`、`ui.openExternal`、`storage.blob.put` / `delete` 和全部 `agent.*`、`account.*`。
  需要 Worker 或网络的处理放到面板里做，用 `surface.postMessage` 传结果（见 13.3）。
- 生命周期：切到别的标签（或换分屏）时插件只是被隐藏，页面不卸载、会话不关，页面里的状态都在，
  切回来接着用，宿主也不弹确认框。真正销毁实例的时机：
  - 关闭标签、改用内置编辑器或换别的插件打开。这时有未保存修改，宿主先弹「保存 / 不保存 / 取消」；
  - 宿主同时最多保留 5 个插件编辑器实例（含正在显示的），超出时销毁最久没显示的那个；
  - 切换项目时，销毁所有隐藏着的实例；
  - 插件被停用或卸载；
  - 切换账号时全部销毁。

  中间三种情况会跳过有未保存修改的实例，所以内容一有改动就调 `ui.setDirty(true)`，否则隐藏期间可能被
  回收。被销毁的标签再显示时会重新加载页面、开新会话，所以仍然建议把草稿和视图状态暂存到
  `stabledgePlugin.storage`，启动时恢复。隐藏期间宿主工具栏的保存不会发给它（`onSaveRequested`
  不触发），关闭时确认框里的「保存」照常发。
  文件被外部修改（如 Agent 改写）且标签没有未保存修改时，宿主会重开会话（标签隐藏时推迟到切回来再重开），
  插件应在启动时重新 `readDocument()`，不要缓存旧内容。重启应用后，记住了该插件的扩展名会自动用插件重新打开。
  失败码：`PLUGIN_EDITOR_WRITE_DENIED`（只读或未授权）、`PLUGIN_EDITOR_WRITE_CONFLICT`
  （文件已被外部修改，宿主不会覆盖，提示用户重新打开）、`PLUGIN_EDITOR_PATH_DENIED`
  （写回时文件已被删除或移出允许范围）。
  除 `readDocument` / `saveDocument` / `onSaveRequested` 外不要臆造其它 `editor.*` 方法。

## 8. SDK：`stabledgePlugin.window` 与 `stabledgePlugin.profile`

统一这样取用：

```javascript
const win = window.stabledgePlugin.window;
const profile = window.stabledgePlugin.profile;
```

这两个对象在所有界面都存在（面板、整页、编辑器、窗口都有），所以对象存在
**不能**用来判断「当前是不是在窗口里」。判断是否在窗口里，看 `ready()` 返回值里有没有
`initial_context.window_handle`；下表「在哪里调用」一列写着「窗口内」的方法，在其他界面调用会被宿主拒绝。

### 8.1 方法

| 方法 | 在哪里调用 | 返回 | 说明 |
| --- | --- | --- | --- |
| `win.open(windowId)` | 同插件任一 surface | `{ window_handle }` | 必须在用户手势内调用；`single_instance` 已打开时聚焦并返回旧句柄 |
| `win.close(handle?)` | 同插件任一 surface | `null` | 省略句柄关闭当前窗口（先淡出约 180 ms 再关）；带句柄关别的窗口是立即关。只能关本插件的窗口。在面板、整页等非窗口界面里必须带句柄，否则 `PLUGIN_WORKSPACE_INVALID_REQUEST` |
| `win.focus(handle)` | 同插件任一 surface | `null` | 必须在用户手势内调用，防抢焦点 |
| `win.setTitle(title)` | 窗口内 | `null` | 只改后半段，1–80 字，纯文本；空串或超长返回 `PLUGIN_WORKSPACE_INVALID_REQUEST` |
| `win.setLayout(layoutId)` | 窗口内 | `{ size }` | 只能切到本窗口 `layouts[]` 声明过的布局；`size` 是声明尺寸，宿主还会按工作区夹紧，实际以视口为准（见 11.2） |
| `win.startDragging()` | 窗口内（三种外壳都可用） | `null` | 在 `pointerdown` 处理函数里调用 |
| `win.capabilities()` | 窗口内 | 见 8.2 | 实际生效的能力 |
| `win.displays()` | 窗口内 | `[{ index, width, height, primary }]` | 需要 `ui.window.position`，见 13.2 |
| `win.setPosition({ x, y, display })` | 窗口内 | `null` | 需要 `ui.window.position`，见 13.2 |
| `win.on(name, listener)` | 同插件任一 surface | 取消订阅函数 | 事件见 8.4 |
| `profile.setStatus(itemId, text)` | 面板、整页、顶栏、编辑器标签、独立窗口、悬浮窗 | `{}` | 最多 48 字，超出的部分被截掉、不报错；空串清除；同一项两次写入至少间隔 500 ms（各界面共用计时） |

- 标「窗口内」的方法在面板、整页等非窗口界面里调用，返回 `PLUGIN_WINDOW_PERMISSION_DENIED`
  （message 是 `<方法> is only available inside a window`）。不要靠这个错误来判断页面是不是跑在窗口里，
  看 `ready()` 返回的 `initial_context` 里有没有 `window_handle`。几个窗口共用一个页面时，用
  `initial_context.window_id`（等于 `windows[].id`）分辨自己是哪个窗口。
- 窗口里要先 `await ready()` 再调 `capabilities()` 等方法。
- `profile.setStatus` 在独立窗口和悬浮窗里也能直接调用：宿主把请求转给主窗口写信息条，规则和错误码
  与主窗口里一致。主窗口暂时不可用（刚启动、重载中）时返回 `PLUGIN_AGENT_LITE_UNAVAILABLE`（`retryable: true`），
  稍后重试（用法见 8.5）。
- `window_handle` 是宿主签发的不透明字符串，只在当前会话有效，**不要持久化**，也不要从中
  解析任何信息。
- `open` / `focus` 的「用户手势」指真实的点击、按键等激活事件，与 `ui.openExternal`
  相同；在定时器、Promise 回调深处或页面加载时调用会被拒绝。
- 用户手势由宿主核实：宿主页面通过浏览器读取请求发出时插件页面是否处于用户激活状态，SDK 请求里
  的 `user_activated` 只是插件自报，宿主不采信。`open`、`focus` 和用户拖动窗口后 30 秒内的
  `setPosition` 必须经 `window.stabledgePlugin` 调用；绕过 SDK、自己给宿主发消息的请求一律返回
  `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`。
- 浏览器的激活状态只保留约 5 秒：点击处理函数里先 `await` 慢操作（超过约 5 秒）再调用会因激活
  过期而失败，要在处理函数里尽早调用，慢操作放到调用之后。

### 8.2 `capabilities()`

```json
{
  "platform": "windows",
  "chrome": "none",
  "transparent": false,
  "always_on_top": true,
  "taskbar": false,
  "rounded_corners": true,
  "layouts": ["orb", "card"],
  "position": false
}
```

返回的是宿主按「已授予权限 + 平台能力」裁剪后的结果。插件据此调整外观：例如
`transparent: false` 时给根元素铺自己的实色背景，不要依赖宿主的降级底色（见第 5 节）。

- `rounded_corners` 只在三个条件同时满足时为 `true`：`chrome: "none"`、透明没有生效、系统是
  Windows 或 macOS。`app` / `system` 外壳恒为 `false`（圆角归系统窗口框，不用插件处理）；透明生效时
  也是 `false`，圆角要插件自己画。
- `layouts` 是本窗口声明的布局 **id 字符串数组**（不含尺寸、锚点），判断某布局是否可用写
  `caps.layouts.includes("menu")`；尺寸以 manifest 为准，`setLayout` 返回 `{ size }`。
- `platform` 是操作系统名（常见为 `"windows"`、`"macos"`，也可能是 `"linux"` 等其他值），不是
  manifest `platforms` 里的 `windows-x86_64` 这类平台标签。按它分支时要有默认分支。
- `position` 为 `true` 表示 `ui.window.position` 已授予（此时窗口带位置角标）。
- 窗口里 `ready()` 返回值的 `initial_context` 也带一份同形状的 `capabilities`，另有
  `window_handle`、`window_id`，以及切过布局时的 `layout_id`。

### 8.3 拖拽区

三种外壳的窗口里都能用；`chrome: "none"` 没有标题栏，必须自己标出拖拽区。宿主注入的 SDK 会在
窗口内自动处理两个属性，通常不必手写 `startDragging`：

```html
<header data-se-drag-region>
  拖这里移动窗口
  <button data-se-no-drag type="button">设置</button>
</header>
```

- `[data-se-drag-region]` 元素上的主键单击按下会开始拖动窗口；
- 拖拽区里这些元素自动排除，照常接收点击：带 `data-se-no-drag` 的元素，以及 `button`、`input`、
  `textarea`、`select`、`option`、`a` 和可编辑（`contenteditable`）元素；
- SDK 在冒泡阶段监听 `pointerdown`，插件在自己的处理函数里 `stopPropagation()` 就不会触发拖动；
- 需要自定义判定时，在 `pointerdown` 里自己调用 `win.startDragging()`。

### 8.4 事件

宿主把事件发给同插件所有存活的 surface（面板、整页、各窗口）：

| 事件名（`win.on`） | Bridge 事件 | 载荷 |
| --- | --- | --- |
| `opened` | `window.opened` | `{ window_id, window_handle }` |
| `closed` | `window.closed` | `{ window_id, window_handle, reason }` |
| `focus_changed` | `window.focus_changed` | `{ window_handle, focused }`（宿主已去抖） |

`reason` 取值：`user`（用户关闭）、`plugin`（插件调 `close`）、`disabled`（插件被停用、
卸载、升级或撤权）、`logout`（退出登录 / 切换身份），没有其他取值。插件页面崩溃时窗口不会
关闭，也不发 `closed`：窗口里显示宿主的崩溃提示和关闭按钮，用户点关闭后才发 `closed`
（`reason: "user"`）。

- **关闭拦不住。** 没有「关闭前」事件，插件不能在用户关窗时弹「是否保存」，也不能阻止关闭；`closed` 到达时窗口已经
  销毁。有改动就随手写进 `storage`。
- `focus_changed`：得到焦点立即发；失去焦点等 150 ms，期间又拿回焦点就不发。状态没变时不重复发。

### 8.5 个人信息条状态

```javascript
async function showRemaining(minutes) {
  await window.stabledgePlugin.profile.setStatus("timer_status", `剩余 ${minutes} 分钟`);
}
```

`itemId` 必须是 `profile_items[].id`；文字按纯文本显示，含 HTML 也不会被解析。

- 侧栏面板、整页、顶栏、编辑器标签、独立窗口和悬浮窗里都能调用；窗口里的调用由宿主转给主窗口，
  见 8.1。
- `itemId` 不是本插件声明的项，或插件没有声明 `profile_items`：`PLUGIN_WORKSPACE_PERMISSION_DENIED`。
- 同一项 500 ms 内写第二次：`PLUGIN_WORKSPACE_RATE_LIMITED`。倒计时这类状态按秒或更慢更新。
- 显示前宿主把文字压成一行：控制字符和文字方向控制符换成空格，换行和连续空白并成一个空格，去掉首尾空白，
  再截到 48 个字（按 Unicode 码点数，一个汉字算一个）。
- 状态文字只存在内存里：应用重启或主窗口重新加载后就没有了，插件停用或卸载后宿主也会清掉，插件界面或 Worker
  下次运行时要重新写一遍。

### 8.6 错误码

Bridge 调用失败时 `error.code` 为以下之一（按 code 分支，不匹配 message）：

| Code | 何时出现 | 处理 |
| --- | --- | --- |
| `PLUGIN_WINDOW_NOT_DECLARED` | `open` 的 id 不在 `windows[]` 里 | 修正 manifest 或调用参数 |
| `PLUGIN_WINDOW_LIMIT_REACHED` | 同时打开的窗口数到了上限：每个插件 4 个，所有插件合计 12 个。`single_instance` 窗口已打开时**不**报这个码，`open` 会聚焦它并返回旧句柄 | 关掉已有窗口后再试，不要循环重试 |
| `PLUGIN_WINDOW_PERMISSION_DENIED` | 缺 `ui.window`，或请求的敏感能力未被用户授予 | 展示授权指引，按 `capabilities()` 降级 |
| `PLUGIN_WINDOW_NOT_FOUND` | 句柄不属于本插件、窗口已关闭或句柄已过期 | 丢弃旧句柄，重新 `open` |
| `PLUGIN_WINDOW_LAYOUT_NOT_DECLARED` | `setLayout` 的 id 不在当前窗口 `layouts[]` 里 | 修正 manifest 或参数 |
| `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED` | `open` / `focus`（或拖动后 30 秒内的 `setPosition`）不在用户手势内、激活已过期，或请求没经 SDK 发出 | 改为由按钮点击触发，经 SDK 在处理函数里尽早调用 |
| `PLUGIN_WINDOW_OPEN_FAILED` | 宿主创建原生窗口失败（资源不足、平台不支持该外壳） | 可重试；提示用户稍后再试 |
| `PLUGIN_WINDOW_RATE_LIMITED` | `setPosition` 每窗口每秒超过 4 次 | 可重试，但要先降低频率，不要紧密循环重试 |
| `PLUGIN_WINDOW_DISPLAY_NOT_FOUND` | `setPosition` 的 `display` 不在 `displays()` 里（显示器已拔掉） | 重新 `displays()` 后再选 |
| `PLUGIN_WINDOW_WEB_CONTENT_INVALID` | 网页窗口配置没通过运行时检查，或对网页窗口调用了 `setTitle` / `setLayout` / `setPosition` / `displays` | 网页窗口的标题和位置由宿主管，不要调用这些方法 |
| `PLUGIN_WINDOW_WEB_ANY_DISABLED` | 打开 `web_any` 窗口时，用户没在「设置 → 插件 → 开发者」里开启总开关 | 提示用户去开启，或改用 `web_allowlist` |
| `PLUGIN_WINDOW_SIGNED_OUT` | 用户没登录（停在登录页、强制改密页，或会话已失效）。这时宿主已关掉所有插件窗口，重新登录后常驻主窗口会自动重开 | 不要重试，等用户登录 |

`error.retryable` 为 `true` 的只有 `PLUGIN_WINDOW_OPEN_FAILED` 和 `PLUGIN_WINDOW_RATE_LIMITED`，其余 10 个
都要改代码、改清单或由用户操作后才会好。参数形状不对（如 `setTitle` 传空串、`setPosition` 的坐标
不是整数）返回的是 `PLUGIN_WORKSPACE_INVALID_REQUEST`，不在上表。网页窗口跳到白名单之外被拦时，
插件代码**收不到任何错误或事件**：宿主只在窗口标题上临时显示「已拦截 …」（见 14.3）。协议里登记的
`PLUGIN_WINDOW_WEB_NAVIGATION_BLOCKED` 只在宿主内部使用，不会出现在 `error.code` 里，不要为它写分支。

## 9. 安装校验错误

窗口与出现位置的 manifest 错误在 `plugin_pack` 与安装时统一返回 `PLUGIN_MANIFEST_INVALID`，
message 精确到出错字段，例如：

| message 中的字段 | 原因 |
| --- | --- |
| `contributions.windows (requires ui.window)` | 有窗口但没申请 `ui.window` |
| `requested_permissions (ui.window.* requires contributions.windows)` | 申请了窗口权限却没有窗口 |
| `contributions.windows[].workspace` | 引用了不存在的 workspace |
| `contributions.windows[].transparent (requires chrome none)` | 透明窗口不是 `chrome: "none"` |
| `contributions.windows[].transparent (requires ui.window.transparent)` | 透明但没申请对应权限 |
| `contributions.windows[].always_on_top (requires ui.window.always_on_top)` | 置顶但没申请对应权限 |
| `contributions.windows[].taskbar (requires ui.window.hide_taskbar)` | 隐藏任务栏项但没申请对应权限 |
| `contributions.windows[].chrome (网页窗口必须设置 chrome: "system")` | 声明了 `content`，却没有显式写 `chrome: "system"` |
| `contributions.windows[].content (web_allowlist 需要申请 ui.window.web)` / `(web_any 需要申请 ui.window.web_any)` | 网页窗口缺少对应权限 |
| `contributions.windows[].content.allowed_origins (...)` / `content.url (...)` | 白名单或起始地址不合规，括号里写了怎么改 |
| `requested_permissions (ui.window.web 需要至少一个 ...)` | 申请了网页权限，却没有对应的网页窗口 |
| `requested_permissions (声明 web_any 网页窗口时不能申请 ui.window.position)` | `web_any` 与自定坐标互斥 |
| `contributions.windows[].launch (requires single_instance)` | `launch: "window"` 却写了 `single_instance: false` |
| `contributions.windows[].launch (only one window per workspace may launch)` | 同一 workspace 有多个 `launch: "window"` |
| `contributions.windows[].launch (window and panel cannot share a workspace)` | 同一 workspace 既有 `launch: "window"` 又有 `launch: "panel"` |
| `contributions.windows[].size (out of bounds)` | 宽高越出 48/120–3840 |
| `contributions.windows[].size (min_size <= size <= max_size)` | 尺寸关系不成立 |
| `contributions.windows[].layouts` / `layouts[].size` | 布局超过 8 个、id 重复或尺寸越界 |
| `contributions.windows (too many)`、`contributions.windows[].id`、`contributions.windows[].title` | 窗口超过 8 个；id 不合规或重复；标题不合规（为空或超长） |
| `contributions.pages (too many)`、`contributions.pages[].id` / `.title` / `.workspace` / `.icon` | 整页超过 1 个；id 不合规或重复；标题不合规；引用的 workspace 不存在；`icon` 不是 `resources[]` 里的 id |
| `contributions.profile_items (too many)`、`contributions.profile_items[].id` / `.label` / `.icon` / `.menu` / `.menu[].opens` | 信息条项超过 2 个；id 不合规或重复；`label` 不合规；`icon` 不是 `resources[]` 里的 id；菜单项超上限、菜单项 id 重复或文字不合规；菜单项 `opens` 指向的 workspace、窗口或整页不存在 |
| `contributions.editors (too many)`、`contributions.editors[].id` / `.title` / `.workspace` / `.extensions` | 编辑器超过 8 个；id 不合规或重复；标题不合规；引用的 workspace 不存在；`extensions` 为空、超上限、有重复或有不合规的扩展名 |
| `requested_permissions (editor.write_document requires a readwrite editor)` | 申请了 `editor.write_document`，却没有 `mode: "readwrite"` 的编辑器 |

插件名保留名单在安装与升级时检查，命中同样返回 `PLUGIN_MANIFEST_INVALID`：插件名（含各语言
`display_name`）规范化（全角转半角、转小写、去空白与常见分隔符）后，与应用名（StablEdge、
StablEdge Island 等）、系统窗口名（Windows 安全中心、用户账户控制、任务管理器、系统设置、
钥匙串访问等及英文名）或「安全确认」相同、以其开头或结尾都拒绝；与宿主短词（设置、插件、
技能、知识库、登录、Settings、Plugin、Plugins、Skills、Knowledge Base、Login、Sign in、Finder）
完全相同也拒绝。「翻译插件」「Pathfinder」这类正常名字不受影响。

## 10. 示例一：`chrome: "app"` 有边框窗口

需求：侧栏面板里有一个按钮，点一下打开同一页面的独立窗口；窗口里能改标题。面板要保留，所以窗口写
`launch: "panel"`；不写的话这个窗口会成为入口窗口，面板消失，「在新窗口打开」按钮也就没有地方放了（2.1）。

目录（插件创建模式现场生成）：

```text
board-window/
├── plugin.json
└── payload/
    ├── ui/index.html
    ├── ui/app.js
    ├── ui/styles.css
    └── resources/icon.png      # 200×200 PNG
```

`plugin.json`：

```json
{
  "schema_version": 3,
  "plugin_id": "com.example.board-window",
  "name": "Board Window",
  "display_name": "看板窗口",
  "description": "在独立窗口里打开任务看板。",
  "plugin_type": "workspace",
  "version": "0.1.0",
  "minimum_app_version": "0.4.5",
  "icon": { "resource_id": "icon" },
  "contributions": {
    "resources": [
      { "id": "icon", "path": "payload/resources/icon.png", "media_type": "image/png" }
    ],
    "workspaces": [
      {
        "id": "main",
        "title": "看板",
        "entrypoint": "payload/ui/index.html",
        "bridge_version": "1.0",
        "allowed_placements": ["replace_editor"],
        "default_placement": "replace_editor"
      }
    ],
    "windows": [
      {
        "id": "board",
        "title": "看板",
        "workspace": "main",
        "launch": "panel",
        "chrome": "app",
        "size": { "width": 720, "height": 520 },
        "min_size": { "width": 480, "height": 360 },
        "position": "center"
      }
    ]
  },
  "workers": [],
  "requested_permissions": [
    { "permission": "ui.window", "worker": "host", "optional": false }
  ],
  "required_services": [],
  "platforms": ["windows-x86_64", "macos-aarch64", "macos-x86_64"],
  "files": {},
  "publisher": "Local developer"
}
```

`payload/ui/index.html`（脚本必须外置，内联 `<script>` 会被 CSP 拦截）：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>Board</title>
    <link rel="stylesheet" href="./styles.css" />
    <script src="./app.js" defer></script>
  </head>
  <body>
    <main>
      <h1 id="where">看板</h1>
      <button id="open" type="button">在新窗口打开</button>
      <label>窗口标题 <input id="title" maxlength="80" value="看板" /></label>
      <button id="rename" type="button" hidden>更新标题</button>
      <p id="status" role="status"></p>
    </main>
  </body>
</html>
```

`payload/ui/app.js`：

```javascript
const statusLine = document.querySelector("#status");
const openButton = document.querySelector("#open");
const renameButton = document.querySelector("#rename");
const titleInput = document.querySelector("#title");

function report(error) {
  statusLine.textContent = error?.code ? `${error.code}` : String(error);
}

async function initialize() {
  const host = await window.stabledgePlugin.ready();
  const win = window.stabledgePlugin.window;
  if (!win) {
    openButton.disabled = true;
    statusLine.textContent = "当前 StablEdge 版本不支持独立窗口";
    return;
  }
  // 窗口里 ready() 的返回值带 initial_context.window_handle，面板里没有。
  const inWindow = Boolean(host.initial_context?.window_handle);
  document.querySelector("#where").textContent = inWindow ? "看板（窗口）" : "看板（面板）";
  openButton.hidden = inWindow;
  renameButton.hidden = !inWindow;
  win.on("closed", ({ reason }) => {
    statusLine.textContent = `窗口已关闭：${reason}`;
  });
}

openButton.addEventListener("click", async () => {
  try {
    // 必须直接在点击处理函数里调用，不能先 await 别的长操作。
    await window.stabledgePlugin.window.open("board");
  } catch (error) {
    report(error);
  }
});

renameButton.addEventListener("click", async () => {
  try {
    await window.stabledgePlugin.window.setTitle(titleInput.value.trim() || "看板");
  } catch (error) {
    report(error);
  }
});

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", () => void initialize(), { once: true });
```

`styles.css` 按需编写。窗口标题栏会显示「看板窗口 · 看板」，改标题后变为「看板窗口 · 新标题」。

## 11. 示例二：`chrome: "none"` 透明悬浮窗

需求：桌面上一个 64×64 的悬浮小球，点击展开成 320×200 的卡片，右下角保持不动；可拖动；
平台或用户不允许透明时退化为实色圆角方块。这是外置窗口插件：没有面板，入口直接开窗。

`plugin.json` 中与示例一不同的部分（其余字段同示例一）：

```json
"contributions": {
  "resources": [
    { "id": "icon", "path": "payload/resources/icon.png", "media_type": "image/png" }
  ],
  "workspaces": [
    {
      "id": "float_ui",
      "title": "悬浮球",
      "entrypoint": "payload/ui/float.html",
      "bridge_version": "1.0",
      "allowed_placements": ["replace_editor"],
      "default_placement": "replace_editor"
    }
  ],
  "windows": [
    {
      "id": "float",
      "title": "悬浮球",
      "workspace": "float_ui",
      "chrome": "none",
      "transparent": true,
      "shadow": false,
      "resizable": false,
      "taskbar": false,
      "always_on_top": true,
      "size": { "width": 64, "height": 64 },
      "min_size": { "width": 64, "height": 64 },
      "max_size": { "width": 320, "height": 200 },
      "position": "bottom_right",
      "layouts": [
        { "id": "orb", "size": { "width": 64, "height": 64 }, "anchor": "bottom_right" },
        { "id": "card", "size": { "width": 320, "height": 200 }, "anchor": "bottom_right" }
      ]
    }
  ]
},
"requested_permissions": [
  { "permission": "ui.window", "worker": "host", "optional": false },
  { "permission": "ui.window.transparent", "worker": "host", "optional": true },
  { "permission": "ui.window.always_on_top", "worker": "host", "optional": true },
  { "permission": "ui.window.hide_taskbar", "worker": "host", "optional": true }
]
```

要点：

- 小球 64×64 低于有边框窗口的 120 下限，所以必须 `chrome: "none"`；`min_size` 写 64×64，
  两个布局都在 `min_size`–`max_size` 之间。
- 只有一个 workspace `float_ui`，窗口 `float` 没写 `launch`、是单实例，按 2.1 第 3 条成为入口窗口，所以这个
  插件没有面板，也不需要「打开悬浮球」按钮：用户在安装确认页点「安装并启用」后小球直接出现，之后从宿主的
  插件入口打开，或在安装时选「常驻」随应用启动打开（2.2）。用了 `i18n` 时，每种语言都要给 `float_ui` 写
  `workspaces.{id}.title`。
- `ui.window` 是必需权限：它没授予时入口点了没有反应。三项敏感权限都是 optional，安装确认页默认勾选；
  用户取消时窗口仍能打开，只是不透明、不置顶、显示任务栏项。
- 这个插件没有 Worker，Agent 用不上它（2.1）。要让 Agent 能调用，加 Worker 和包内 Skill。

`payload/ui/float.html`：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>Float</title>
    <link rel="stylesheet" href="./float.css" />
    <script src="./float.js" defer></script>
  </head>
  <body class="layout-orb">
    <div id="orb" class="orb" data-se-drag-region>
      <button id="expand" type="button" data-se-no-drag aria-label="展开">●</button>
    </div>
    <section id="card" class="card" hidden>
      <header data-se-drag-region>
        <span>悬浮卡片</span>
        <button id="collapse" class="se-btn se-btn--ghost" type="button" data-se-no-drag>收起</button>
      </header>
      <p id="note"></p>
    </section>
  </body>
</html>
```

`payload/ui/float.css`（颜色、字号、圆角全部用 `--se-*`，明暗自动跟随应用；规则见
`workspace-agent.md`「插件 UI 主题与视觉」）：

```css
html,
body {
  margin: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  /* 透明窗口覆盖主题样式表给 body 的底色；字体沿用 --se-font-sans */
  background: transparent;
  font-family: var(--se-font-sans);
}
.orb {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--se-accent);
  cursor: grab;
}
.orb button {
  border: 0;
  background: transparent;
  color: var(--se-accent-fg);
  font-size: var(--se-fs-title);
  cursor: pointer;
}
.card {
  box-sizing: border-box;
  width: 320px;
  height: 200px;
  padding: 12px 16px;
  border-radius: var(--se-radius-lg);
  border: 1px solid var(--se-border);
  background: var(--se-surface-elevated);
  color: var(--se-fg);
  font-size: var(--se-fs-body);
}
/* 右上角 20×20 是宿主关闭角标热区：卡片头部右侧留出空间，按钮不放进这个角 */
.card header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-right: 24px;
  cursor: grab;
}
/* 平台或用户不允许透明时：整窗铺实色，小球改为圆角方块 */
body.opaque {
  background: var(--se-accent);
}
body.opaque .orb {
  border-radius: var(--se-radius-lg);
}
body.opaque.layout-card {
  background: var(--se-surface-elevated);
}
```

`payload/ui/float.js`：

```javascript
const orb = document.querySelector("#orb");
const card = document.querySelector("#card");
const note = document.querySelector("#note");

async function applyLayout(layoutId) {
  const win = window.stabledgePlugin.window;
  try {
    await win.setLayout(layoutId);
  } catch (error) {
    note.textContent = error?.code ?? String(error);
    return;
  }
  const isCard = layoutId === "card";
  orb.hidden = isCard;
  card.hidden = !isCard;
  document.body.classList.toggle("layout-card", isCard);
  document.body.classList.toggle("layout-orb", !isCard);
}

async function initialize() {
  await window.stabledgePlugin.ready();
  const win = window.stabledgePlugin.window;
  if (!win) return;
  const caps = await win.capabilities();
  // 不假定 manifest 声明一定生效：按实际能力降级。
  document.body.classList.toggle("opaque", !caps.transparent);
  const hints = [];
  if (!caps.transparent) hints.push("当前平台或授权不支持透明");
  if (!caps.always_on_top) hints.push("未置顶");
  note.textContent = hints.join("；");
}

document.querySelector("#expand").addEventListener("click", () => void applyLayout("card"));
document.querySelector("#collapse").addEventListener("click", () => void applyLayout("orb"));

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", () => void initialize(), { once: true });
```

拖拽由 `data-se-drag-region` 自动处理；按钮带 `data-se-no-drag`，点击不会变成拖动。

### 11.1 无边框小窗的右键菜单（自绘 + 布局切换）

宿主**不提供**原生右键菜单 API；插件窗口的 WebView 默认右键菜单已关闭（Windows），也不能开
DevTools 调试。桌宠、悬浮球这类小窗要菜单，只能在页面里自己画。小窗放不下菜单时，声明一个
大一号的布局，右键时切过去：

```json
"size": { "width": 160, "height": 180 },
"min_size": { "width": 160, "height": 180 },
"max_size": { "width": 360, "height": 240 },
"position": "bottom_right",
"remember_bounds": false,
"layouts": [
  { "id": "pet", "size": { "width": 160, "height": 180 }, "anchor": "bottom_right" },
  { "id": "menu", "size": { "width": 360, "height": 240 }, "anchor": "bottom_right" }
]
```

两个布局锚在同一个角（这里是右下），切到 `menu` 时窗口向左上扩，右下角不动。角色用
`position: fixed; right: 0; bottom: 0` 贴在右下，就能在屏幕上原地不动；菜单卡片画在它左边，
用户点选时能实时看到角色变化。

规则：

- 先等视口真的变宽再显示菜单：`setLayout` 返回时页面视口可能还没更新，直接显示会闪一下。
  监听 `resize` 或轮询 `innerWidth`，设超时兜底。
- 收起时机：Esc、点菜单外、点「完成」、窗口失焦（页面 `blur`）。收起后 `setLayout` 回小布局。
- `capabilities().layouts` 里没有 `menu`，或 `setLayout` 失败时，退回「菜单直接盖在角色上」，
  不要报错了事。
- 展开区域里除了菜单卡片，`html`、`body` 和所有容器都必须透明（`background: transparent`），
  否则角色左上会多出一块底色。
- 卡片不要放进右上角 20×20 的宿主关闭热区：卡片贴左或留出 `top`/`right` 边距。
- 拖动区只放在角色上，菜单卡片的按钮都带 `data-se-no-drag`。

```javascript
const LAYOUT_PET = "pet";
const LAYOUT_MENU = "menu";
// 介于 pet 宽 160 与 menu 宽 360 之间：视口超过它就认为已展开（宿主可能按工作区再夹紧）。
const EXPANDED_MIN_WIDTH_PX = 300;
const EXPAND_TIMEOUT_MS = 500;

const win = window.stabledgePlugin.window;
const menu = document.querySelector("#menu");
let menuOpen = false;

function waitForWidth(minWidth) {
  return new Promise((resolve) => {
    if (window.innerWidth >= minWidth) return resolve(true);
    const done = (ok) => { window.removeEventListener("resize", check); clearTimeout(timer); resolve(ok); };
    const check = () => { if (window.innerWidth >= minWidth) done(true); };
    const timer = setTimeout(() => done(window.innerWidth >= minWidth), EXPAND_TIMEOUT_MS);
    window.addEventListener("resize", check);
  });
}

async function openMenu() {
  if (menuOpen) return;
  menuOpen = true;
  const caps = await win?.capabilities().catch(() => null);
  let expanded = false;
  if (caps?.layouts.includes(LAYOUT_MENU)) {
    expanded = await win.setLayout(LAYOUT_MENU).then(() => waitForWidth(EXPANDED_MIN_WIDTH_PX), () => false);
  }
  // 展开失败：菜单盖在角色上（overlay 样式由插件自定）。
  menu.classList.toggle("overlay", !expanded);
  menu.hidden = false;
}

async function closeMenu() {
  if (!menuOpen) return;
  menuOpen = false;
  menu.hidden = true;
  await win?.setLayout(LAYOUT_PET).catch(() => {});
}

document.addEventListener("contextmenu", (event) => { event.preventDefault(); void openMenu(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") void closeMenu(); });
document.addEventListener("pointerdown", (event) => { if (menuOpen && !menu.contains(event.target)) void closeMenu(); });
// 右键后焦点在插件页面内，窗口失焦时页面会收到 blur。
window.addEventListener("blur", () => void closeMenu());
document.querySelector("#menu-done").addEventListener("click", () => void closeMenu());
```

### 11.2 `setLayout` 的行为与已知限制

- 锚点不动：宿主取当前窗口锚点所在的屏幕坐标，按新尺寸反推左上角，再**夹紧到所在显示器工作区**。
  窗口贴近屏幕左边（或上边）时往左扩会被推回屏幕内，锚点和角色会跟着挪一点；收回小布局时按挪过
  的位置计算，不会自动回到原处。
- 新尺寸同样会被夹到工作区以内，所以实际视口可能小于声明尺寸，布局以 `innerWidth` / `innerHeight`
  为准。
- 宿主先改尺寸、再改位置，两步之间可能看到一帧窗口在旧位置变大；透明窗口里展开区域保持透明、
  先等视口变宽再显示内容，可以基本盖住这一帧。
- `remember_bounds: true` 时宿主在移动 / 缩放事件里记录位置和尺寸，节流是前沿触发：距上次写入
  不足 500 ms 的事件直接丢弃，**不补写最后一次**。会切布局的窗口记下来的可能是展开状态的尺寸，或位置有偏移，下次打开就会出现
  在错误的位置、错误的大小。做法二选一：
  - 不需要记位置时直接 `remember_bounds: false`（固定角落的小窗推荐这样）；
  - 需要记位置时，关闭前（例如「退出」菜单项里）先 `setLayout` 回小布局，再 `win.close()`。
    用户直接点关闭热区时没有机会收回，这一点无法完全避免。

## 12. 注意事项

- **用户激活**：`window.open` / `window.focus` 只能由用户点击、按键直接触发；不要在页面加载、
  定时器或 Worker 结果回调里自动开窗。入口窗口随应用启动打开由用户选的「常驻」决定
  （见 2.2），那是宿主替插件开的，插件左右不了。激活由宿主经浏览器核实
  （见 8.1），约 5 秒后过期，在点击处理函数里尽早调用。
- **不抢焦点**：窗口只在用户操作时获得焦点；不要循环 `focus` 把窗口拉到前台。
- **不要假定透明可用**：Win10 专版或用户未授权时会退化为不透明，
  始终读 `capabilities()`，并给不透明状态准备好看的实色外观。
- **关闭角标热区**：`chrome: "none"` 右上角 20×20 归宿主，插件收不到这块的点击；
  不要在这里放按钮，也不要试图遮挡。用户还能从「插件窗口」列表找到并关闭隐藏了任务栏项的窗口。
- **显示时机**：窗口创建时是隐藏的，宿主等插件页面的 `ready()` 返回后才显示并淡入（约 180 ms）；最多等 1.5 秒，
  到点没调 `ready()` 也显示。所以页面要尽早调 `ready()`，不要等数据加载完：调晚了用户点完入口要干等，
  一直不调则每次开窗都慢 1.5 秒。随应用启动打开的窗口显示时不抢焦点。
- **置顶会被宿主临时收回**：宿主弹出安全确认框期间，所有插件窗口（包括这期间新开的）暂时不置顶，确认框关掉后
  恢复；期间置顶权限被撤销的不再恢复。不要假定窗口始终在最上层。
- **主窗口收起时窗口还在**：主窗口隐藏到托盘或收进灵动岛时，插件窗口照常开着，不会跟着关。
- **窗口里的 Agent 和账号接口**（其余方法见 13.6）：独立窗口、悬浮窗和整页放开
  `agent.lite.*`、`agent.trigger` 与 `account.*`（仍要申请对应权限）；窗口里的调用由宿主转给
  主窗口代发，主窗口不可用时这三类调用都返回 `PLUGIN_AGENT_LITE_UNAVAILABLE`（`account.*` 也是这个码，
  不是 `status: "unavailable"`）。窗口和整页发起时不能带截图；
  `agent.context`、`agent.events`、`agent.capture` 照旧被拒（`PLUGIN_WORKSPACE_PERMISSION_DENIED`）。
  编辑器、标题栏、信息条里所有 `agent.*` 与 `account.*` 都被拒。各界面对照见 13.5；需要
  工作区绑定或截图时让用户回到侧栏面板操作。
- **停用即关闭**：插件被停用、卸载、升级，或用户授予、撤销它的任何一项可选权限时，所有窗口立即关闭
  （`reason: "disabled"`）；退出登录、切换身份时关闭（`reason: "logout"`）。窗口里的未保存
  状态要及时写入 `storage`，不要指望 `closed` 事件里还能完成异步保存。
- **位置由宿主记忆**：`remember_bounds` 默认开启，不要自己保存坐标；拔掉外接显示器后宿主
  会把窗口放回可见区域。
- **句柄只在本会话有效**：不要把 `window_handle` 写进 KV；重开应用后重新 `open`。
- **数量上限**：每个插件最多同时开 4 个窗口，所有插件合计 12 个，超出返回
  `PLUGIN_WINDOW_LIMIT_REACHED`；不要为每条数据开一个窗口。
- **插件名**：标题前缀直接用插件名，命名时避开第 9 节的保留名单。
- 不能点击穿透；不接受绝对屏幕坐标；不能让窗口覆盖全屏。

## 13. 补充章节

13.1–13.3 与 13.5 均已定稿，可以使用。

### 13.1 编辑器打开与读写

支持按扩展名用插件编辑器打开文件、只读读取与写回（写回需 `editor.write_document`）。
声明、`readDocument` / `saveDocument` / `onSaveRequested` 的用法和错误码见第 7 节。

### 13.2 插件自定窗口坐标（`ui.window.position`，已定稿）

只在插件窗口里可用（面板、整页里调用返回 `PLUGIN_WINDOW_PERMISSION_DENIED`）。先在
`requested_permissions` 里申请（建议 `optional: true`），用户授予后才能调用：

```json
{ "permission": "ui.window.position", "worker": "host", "optional": true }
```

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `win.displays()` | — | `[{ index, width, height, primary }]`：显示器序号与**工作区**逻辑尺寸 |
| `win.setPosition({ x, y, display })` | `x` / `y`：相对该显示器工作区左上角的逻辑像素整数（-3840–7680）；`display`：`displays()` 的 `index`（0–15） | `null` |

```javascript
const win = window.stabledgePlugin.window;
const caps = await win?.capabilities().catch(() => null);
if (caps?.position) {
  const displays = await win.displays();
  const target = displays.find((d) => d.primary) ?? displays[0];
  // 贴到主显示器右上角，留 16 px 边距；宿主会再夹紧到可见区域。
  await win.setPosition({ x: target.width - 320 - 16, y: 16, display: target.index });
}
```

- 用 `capabilities().position` 判断是否已授权；用户可随时撤销，撤销后立即拒绝，所以每次调用都要
  处理 `PLUGIN_WINDOW_PERMISSION_DENIED` 并退回预设位置。
- 宿主把窗口**夹紧到可见工作区**（不会越出屏幕或盖住任务栏）；每个窗口**每秒最多 4 次**，
  超出返回 `PLUGIN_WINDOW_RATE_LIMITED`，足够做吸附，不能用来持续追随。
- 用户拖动窗口后 **30 秒内**，`setPosition` 必须由点击、按键等用户手势直接触发，否则
  `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`，防止和用户抢窗口。激活由宿主经浏览器核实：必须经
  `window.stabledgePlugin` 调用，绕过 SDK 的请求一律拒绝，插件自报的 `user_activated` 不算；
  激活约 5 秒后过期，要在点击处理函数里尽早调用。
- 宿主不提供鼠标位置和屏幕绝对坐标；`display` 失效（显示器拔掉）返回
  `PLUGIN_WINDOW_DISPLAY_NOT_FOUND`，重新 `displays()` 即可。
- 应用每次启动后，插件第一次以该权限打开窗口时宿主显示一次说明；`web_any` 网页窗口不能申请本权限，网页窗口调用返回
  `PLUGIN_WINDOW_WEB_CONTENT_INVALID`。
- 不需要自定坐标时不要申请，预设 `position` 与
  `remember_bounds` 已能覆盖大部分场景。

### 13.3 窗口间通信（`stabledgePlugin.surface`，已定稿）

同一插件的侧栏面板、整页、顶栏、编辑器和它的各个窗口（同一窗口开多个实例也算）
可以互发消息。消息经宿主转发，surface 之间不直连；**不同插件之间无法通信**。不需要申请
额外权限。个人信息条没有页面，不能收发消息；https 网页窗口（第 14 节）里没有 Bridge，也不能收发。

```javascript
const surface = window.stabledgePlugin.surface;
```

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `surface.postMessage(target, data, options?)` | `target`：`"all"` / `"workspace"` / `"window"` / `"page"` / `"topbar"` / `"editor"`；`data`：可 JSON 序列化的值；`options.window_handle`：只发给这一个窗口（必须配 `target: "window"`） | `{}` |
| `surface.onMessage(listener)` | `listener({ from, data })` | 取消订阅函数 |

- `target: "all"` 发给本插件除自己以外的全部 surface；写具体种类只发给该种类。**发送方自己
  收不到自己的消息**。
- `from` 是宿主填写的发送方身份 `{ surface_kind, window_handle? }`，插件无法伪造。来自窗口的
  消息带 `window_handle`，回复时把它传给 `options.window_handle` 就能只回给那个窗口。
- 句柄只能用 `win.open()` 的返回值、`window.opened` 事件或收到的 `from.window_handle`，
  不要自己拼，也不要持久化。
- **送达不确认**：目标窗口没开或句柄已失效时，消息会被静默丢弃，`postMessage` 照样成功。
  需要确认就让对方回一条应答，并设超时。
- **限制**：`data` 序列化后不超过 64 KiB；只接受 JSON（不支持函数、`undefined`、`NaN`、`Infinity`、
  `Date`、`Map`、类实例、二进制），嵌套不超过 64 层；每个插件的所有 surface 合计每秒最多 60 条。大数据写进
  `storage`，消息里只传键名。高频状态（如拖动、输入）要节流后再发。
- **错误码**：`PLUGIN_SURFACE_MESSAGE_INVALID`（target 非法、`window_handle` 未配 `window`、
  `data` 不是 JSON）、`PLUGIN_SURFACE_MESSAGE_TOO_LARGE`（details 带 `actualBytes` / `limitBytes`）、
  `PLUGIN_SURFACE_MESSAGE_RATE_LIMITED`（稍后重试，不要紧密循环重发）。
- 只在当前会话内有效：窗口关闭或应用重启后，未送达的消息不会保留。需要持久的状态仍写 `storage`。

示例：面板打开窗口、等窗口就绪后推送数据，窗口处理后回传结果。

```javascript
// 面板（workspace）
const api = window.stabledgePlugin;
const pending = new Map(); // window_handle -> 待发送的数据

async function openEditor(item) {           // 在按钮 click 里调用（用户激活）
  const { window_handle } = await api.window.open("editor");
  pending.set(window_handle, item);
}

api.surface?.onMessage(({ from, data }) => {
  if (from.surface_kind !== "window" || !from.window_handle) return;
  if (data?.type === "ready" && pending.has(from.window_handle)) {
    const item = pending.get(from.window_handle);
    pending.delete(from.window_handle);
    api.surface.postMessage("window", { type: "load", item }, { window_handle: from.window_handle });
  } else if (data?.type === "saved") {
    renderItem(data.item);
  }
});

// 窗口（window）
const api = window.stabledgePlugin;
await api.ready();
api.surface?.onMessage(({ from, data }) => {
  if (data?.type === "load") showItem(data.item);
});
api.surface?.postMessage("workspace", { type: "ready" });

function onSave(item) {
  api.surface.postMessage("workspace", { type: "saved", item }).catch((err) => {
    if (err.code === "PLUGIN_SURFACE_MESSAGE_TOO_LARGE") showToast("内容过大，请先保存到存储");
  });
}
```

窗口先发 `ready`，面板收到后再推数据：窗口页面还没订阅 `onMessage` 时发来的消息会丢失。
是否需要消息的 `type` 字段由插件自己约定，宿主不解析 `data`。

### 13.4 已移到第 14 节

窗口内容为 https 网页（L2 / L3）已经定稿，见第 14 节。

### 13.5 Agent Lite、`agent.trigger` 与账号接口在各界面的可用性

权限声明、方法与事件见 `sdk-reference.md` 第 10 节和 `agent-interactions.md` 第 9 节；这里只列
哪种界面能调用。所有界面都要先在 `requested_permissions` 里申请并获用户授予，下表的「可用」
指授予之后。

| 界面 | `agent.lite.*`、`agent.trigger` | `account.*` |
| --- | --- | --- |
| 侧栏面板 | 可用；面板发布过快照时带工作区绑定，没发布过就不带 | 可用 |
| 整页 | 可用；不带工作区绑定，不能带截图 | 可用 |
| 独立窗口、悬浮窗 | 可用，宿主转给主窗口代发；不带工作区绑定，不能带截图；主窗口不可用时 `PLUGIN_AGENT_LITE_UNAVAILABLE` | 可用，同一条中继；主窗口不可用时同样是 `PLUGIN_AGENT_LITE_UNAVAILABLE`，不是 `status: "unavailable"` |
| 编辑器、标题栏、信息条 | `PLUGIN_WORKSPACE_PERMISSION_DENIED` | `PLUGIN_WORKSPACE_PERMISSION_DENIED` |
| 后台 Worker | 没有这些调用；四项权限只授给界面 | 没有 |
| 创作模式开发预览 | 只有 `agent.trigger` 可用；`agent.lite.*` 不支持 | 不支持 |

- `thread: { kind: "current" }`（省略 `thread` 时也是它）在侧栏面板里指面板锚定的对话，
  在整页和窗口里指主窗口当前活动的对话；都没有时新建一个对话（落在输入框当前选中的项目里）。侧栏面板锚在一条还没发过消息的
  新对话上时，发送会把它变成真实对话。
- `agent.context`、`agent.events`、`agent.capture` 在窗口和整页里仍被拒，所以窗口和整页不能
  发布快照、接收 Agent 动作，也不能带截图发起。面板和窗口共用同一个入口页面时（窗口要写
  `launch: "panel"` 才有面板，见 2.1），代码要先判断自己
  是不是在窗口里，窗口里不发布；窗口改了数据后通知面板，由面板重新发布。完整写法见
  `walkthrough.md` 第 4 节。
- `agent.lite.run` 事件只发给发起这一轮的那个界面实例；窗口或整页先关掉，后续事件就丢弃，
  重新打开后用 `agent.lite.threads.list` / `agent.lite.threads.get` 补读结果。
- 开发预览不支持 `agent.lite.*` 和 `account.*`，相关功能要在正式安装后验证（见
  `delivery-troubleshooting.md`「创作模式预览」第 3 条）。

窗口里的这三组调用由宿主转给主窗口代发，比面板多几条规则：

- **等待上限**：`agent.lite.send`、`agent.trigger` 最多等 95 秒，其余方法最多等 25 秒。主窗口没就绪、正在重新加载或
  到点没应答，都返回 `PLUGIN_AGENT_LITE_UNAVAILABLE`（`retryable: true`）。超时后才到的那一轮由宿主停掉，重发不会
  变成两轮同时在跑。
- **不能带截图**：参数里有 `capture_provider_id` 或 `capture_blob_id` 时返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`。
- `agent.lite.reveal` 要在用户点击里调用，否则 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`；成功后宿主把主窗口（或灵动岛）
  拉到前台。
- 窗口里收到的 `account.changed` 事件载荷总是 `{}`，收到后重新读一遍；错误的 `details` 里只有 `reason`、
  `host_error_code`、`field` 三个字段。

### 13.6 独立窗口、悬浮窗和整页里能用哪些方法

窗口和整页不是「只能显示」的界面：除了和 Agent 工作区绑定有关的几项，面板里能调的这里都能调，权限要求也相同
（授权记在它们引用的 workspace 上）。

| 方法 | 独立窗口、悬浮窗 | 整页 |
| --- | --- | --- |
| `ready` | 可用；`granted_permissions` 里没有 `agent.context`、`agent.events`、`agent.capture` | 同左 |
| `storage.*`（KV 和 Blob）、`files.*`、`ui.openExternal` | 可用，和面板读写同一份数据 | 同左 |
| `worker.invoke` / `status` / `cancel`、`services.invoke`、`net.fetch` | 可用 | 同左 |
| `window.*`、`surface.*`、`profile.setStatus` | 可用 | 可用（标「窗口内」的 `window` 方法除外，见 8.1） |
| `agent.lite.*`、`agent.trigger`、`account.*` | 可用，由主窗口代发（见 13.5） | 可用，直接发 |
| `context.publish`、`events.emit`、截图 Provider | `PLUGIN_WORKSPACE_PERMISSION_DENIED` | 同左 |
| `ui.setTitle` | 改窗口标题的后半段，超过 80 字符的部分被截掉 | 改页面标题，同样截断 |
| `ui.close` | 关闭本窗口 | 回到宿主的对话页 |
| `ui.setDirty` | 调用成功但不起作用 | 同左 |
| `ui.requestPlacement` 等其余方法 | `PLUGIN_WORKSPACE_INVALID_REQUEST` | 同左 |

- `ready()` 返回里的 `placement` 在窗口里是所引用 workspace 的 `default_placement`，不表示窗口状态；判断自己是不是
  在窗口里看 `initial_context.window_handle`（见 8.1）。
- 编辑器标签能用的方法少得多，见第 7 节；顶栏界面见 `sdk-reference.md` 第 2 节。

## 14. 网页窗口：窗口里打开 https 网页

给 `windows[]` 的某一项加上 `content`，这个窗口就不再加载包内页面，而是由宿主在独立子 WebView 里打开一个 https 网页。不写 `content` 时行为和以前一样。

**`workspace` 仍然必填**，但在网页窗口里它只是授权与生命周期的锚点：
- 权限记在它上面；
- 它被停用、撤权、卸载或用户登出时，窗口一并关闭；
- **它的页面不会加载**。

### 14.1 两种内容

| `content.kind` | 权限 | 能去哪 | 额外限制 |
| --- | --- | --- | --- |
| `web_allowlist`（推荐） | `ui.window.web` | 只能去 `allowed_origins` 里的 origin | `allowed_origins` 1～16 项 |
| `web_any` | `ui.window.web_any`（敏感） | 任意公网 https | 用户需在「设置 → 插件 → 开发者」里开启（默认关闭）；只能由用户点击打开，随启动不打开；不能同时申请 `ui.window.position`；不写 `allowed_origins` |

两种内容都必须满足下面几条，否则安装时拒绝：
- **显式写 `chrome: "system"`**（省略也不行）；
- 不能写 `always_on_top: true` 或 `transparent: true`；
- `url` 必须是公网 https，最长 2048 字符。

`allowed_origins` 的每一项都写成 `https://主机[:端口]`：
- 小写、punycode，不带路径，不带尾部斜杠，不带 `*`；
- 不能是公共后缀（`com`、`co.uk`、`github.io` 等）；
- 不能是 `localhost` 或私网 IP。

子域名要逐个列出，比如登录页在 `login.example.com`，就要把它也写进去。`url` 的 origin 必须在白名单里。

装上以后，`window.open` 打开网页窗口时宿主还要再查一遍，不过就返回错误、不开窗：

| 情况 | Code |
| --- | --- |
| `web_any`：用户没在「设置 → 插件 → 开发者」里开启 | `PLUGIN_WINDOW_WEB_ANY_DISABLED` |
| `web_any`：不是用户点击触发的打开 | `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED` |
| 对应的网页权限用户没授予（声明成可选时安装页默认不勾） | `PLUGIN_WINDOW_PERMISSION_DENIED` |

所以插件离不开白名单网页窗口时，把 `ui.window.web` 声明成 `optional: false`（14.2 的示例就是这样）；声明成可选，或者用的是
`web_any`，就要接住这些错误：提示用户到插件详情或设置里打开，或者退回用 `ui.openExternal` 交给系统浏览器。

### 14.2 示例：白名单文档窗口

```json
{
  "contributions": {
    "workspaces": [
      { "id": "main", "title": "文档助手", "entrypoint": "payload/ui/index.html", "bridge_version": "1.0",
        "allowed_placements": ["replace_files"], "default_placement": "replace_files" }
    ],
    "windows": [
      {
        "id": "docs",
        "title": "产品文档",
        "workspace": "main",
        "chrome": "system",
        "size": { "width": 1024, "height": 768 },
        "content": {
          "kind": "web_allowlist",
          "url": "https://docs.example.com/guide",
          "allowed_origins": ["https://docs.example.com", "https://login.example.com"]
        }
      }
    ]
  },
  "requested_permissions": [
    { "permission": "ui.window", "worker": "host", "optional": false },
    { "permission": "ui.window.web", "worker": "host", "optional": false }
  ]
}
```

侧栏面板里用按钮点击打开，和普通窗口写法一样：`stabledgePlugin.window.open("docs")`。

`web_any` 只是把 `content` 换成下面这样，并把权限换成 `ui.window.web_any`：

```json
{ "kind": "web_any", "url": "https://news.example.org/" }
```

只有在用户必须自由浏览任意网页时才用它；能列出域名的，一律用 `web_allowlist`。

### 14.3 宿主负责的安全项（插件不能关闭）

- 网页没有 Bridge，也没有 IPC：`stabledgePlugin` 在网页里不存在，网页也读不到插件数据。
- 每个插件有自己独立的 cookie 和存储，卸载时清除。
- 只允许 https；http、file 和自定义协议一律拦截。私网地址拦截。重定向或 iframe 越出白名单时拦截。
- 弹窗一律拒绝；白名单内的 `target=_blank` 链接改为在本窗口打开。
- 下载先弹出宿主确认框，确认后交给系统浏览器。
- 证书错误直接失败，没有「继续访问」。
- 摄像头、麦克风、定位、通知等网页权限请求默认拒绝。
- DevTools、右键菜单、自动填充和密码保存都已关闭。
- **标题由宿主写**，格式为「插件名 · 注册域（完整主机）」；被拦截时临时显示「已拦截 …」。网页的 `<title>` 不会显示。对网页窗口调用 `setTitle`、`setLayout`、`setPosition`、`displays` 会返回 `PLUGIN_WINDOW_WEB_CONTENT_INVALID`。
- macOS / Linux 上的网页窗口使用非持久存储（关窗即登出），部分加固项依赖系统默认行为。

### 14.4 写给用户的话

- 安装页会把它列为「网页窗口」，并显示打开的主机和允许访问的域名。
- 提醒用户在网页窗口里输入密码前，先看标题栏里的域名。
- 不需要网页与插件交互、只是打开一个链接时，继续用 `ui.openExternal` 交给系统浏览器即可，不必申请网页窗口。
