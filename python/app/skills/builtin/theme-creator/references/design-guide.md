# 主题设计指南

变量的完整列表、范围和官方默认值见 `references/tokens.md`；这里讲怎么搭一套好看、好读的主题，以及
manifest 里除 `tokens` 以外各块的写法。宿主的校验是权威：写完一律用 `theme_pack` 检查。

## 一、配色从哪几个变量下手

一套主题通常只需要改 30～60 个变量，其余回落到官方值。按下面的顺序写，明暗两套各写一份：

| 层次 | 变量 | 说明 |
| --- | --- | --- |
| 窗口底色 | `--surface-app`、`--surface-canvas`、`--surface-neutral` | 侧栏和整个窗口的底 |
| 内容面 | `--surface`、`--surface-panel`、`--surface-elevated`、`--surface-overlay` | 对话区、卡片、弹层 |
| 交互面 | `--surface-hover`、`--surface-active`、`--surface-row-hover`、`--surface-row-selected`、`--surface-field` | 悬停、选中、输入框 |
| 区块面板 | `--workspace-conversation-surface`、`--workspace-file-surface`、`--workspace-editor-surface`、`--workspace-terminal-surface`、`--workspace-plugin-surface` | 分屏里各面板的底，彼此差一点点亮度即可 |
| 对话块 | `--chat-block-bg`、`--chat-block-inset-bg`、`--chat-block-hover-bg`、`--user-message-bg` | 工具卡、输入框、用户气泡 |
| 文字 | `--fg`、`--fg-secondary`、`--fg-muted`、`--fg-subtle`、`--sidebar-fg`、`--terminal-fg` | 由深到浅四档，侧栏和终端单独一档 |
| 描边 | `--border-default`、`--border-strong`、`--border-subtle`、`--border-field`、`--pane-border-color` | 比底色深 6%～12% 即可 |
| 主色 | `--wna-primary`、`--wna-primary-hover`、`--wna-primary-active`、`--wna-primary-bg`、`--wna-primary-border`、`--on-accent`、`--focus-ring`、`--switch-on` | 按钮、选中、开关 |
| 主色阶 | `--brand-50` … `--brand-950`、`--fg-link` | 链接、插件标签等引用这组色阶；换主色时整组一起换 |
| 状态 | `--success*`、`--warning*`、`--danger*`、`--info*` | 一般保留官方值；暗色主题里 `-soft` 用低不透明度 |
| 代码与终端 | `--syntax-*`、`--terminal-*`、`--scrollbar-thumb*` | 跟着底色调亮或调暗 |

配色要点：

- **先定底色和主色**，再按亮度推出其余各层。明色：底色亮度高、层与层之间差 2%～5%；暗色：底色接近黑、
  越靠上的层越亮。
- **主色按钮的字**：`--on-accent` 默认白色。主色偏浅（黄、浅绿、浅蓝）时把 `--on-accent` 改成深色，或把主色加深，
  保证 ≥ 4.5。用 `theme_pack` 的 `contrastFailed` 核对。
- 半透明颜色（`rgba`、`color-mix(... transparent)`）适合悬停和选中层；参与对比度检查的五个变量写不透明的字面色。
- 暗色主题别用纯黑 `#000000` 做大面积底色，`#0f1115`、`#14161a` 一类更耐看；文字别用纯白，`#e6e6ea` 左右即可。
- 侧栏玻璃效果来自 `--sidebar-floating-bg`（带透明度）；窗口背板 `--system-backdrop-*` 一般不动。

## 二、圆角、间距与字号

- 圆角：`--radius-xs` 到 `--radius-3xl` 必须从小到大；偏方的主题整体减小（如 2/2/3/4/6/8/10/12px），偏圆的整体加大。
  按钮、气泡、弹窗另有 `--radius-button`、`--radius-bubble`、`--radius-modal`、`--radius-popover`。
- 间距：`--density`（0.75～1.25）整体缩放内边距和间隙；单项见 tokens.md 的 `spacing` 组。
- 字号：`typography.offset` 给六档字号各加一个整数像素（−2～+4），键是 `micro`、`caption`、`body`、`body-lg`、
  `subtitle`、`title`，例如 `{ "body": 1, "body-lg": 1 }`。
- 字体：`typography.font.latin`（西文）和 `typography.font.other`（中日韩等）各指向 `assets/fonts/` 下的一个
  `woff2` / `ttf` / `otf`，最多两个。字体要有可再分发的授权，体积尽量小。

## 三、布局参数（`layout`）

| 字段 | 取值 |
| --- | --- |
| `sidebarWidth` | 侧栏展开宽度，200～360（px，写数字） |
| `chatColumn` | 对话区宽度档位：`auto`、`standard`、`wide`、`fill` |
| `composerMinHeight` | 输入框最小高度，40～72（px） |
| `bubbleMaxWidth` | 用户气泡最大宽度，60～100（%） |
| `workspace` | 面板摆放；会改动用户的分屏布局，用户明确要求时才写（应用时用户可选是否一并应用） |

## 四、背景图（`regions`）

键只能是 `app`（整个窗口）、`conversation`、`file`、`editor`、`terminal`、`page`（设置等页面），最多 6 张图。

```json
"regions": {
  "conversation": { "image": "assets/images/paper.png", "opacity": 1, "blur": 0, "veil": 0.8, "fit": "cover", "focusX": 50, "focusY": 50 }
}
```

- `veil` 是盖在图上的一层底色，保证文字可读，有下限：`app` 0.35，`file`、`page` 0.6，`conversation`、`editor`、
  `terminal` 0.72，上限 0.95。纹理和浅图案可以贴近下限，照片要往上加。
- 浅色、深色两套 tokens 都把 `--assistant-message-bg` 写成看得见的直写颜色（十六进制、`rgb()`、`hsl()`，
  不透明度大于 0；`var()`、`color-mix` 不算）时，文字由 AI 回复底板托住，`conversation` 的下限放宽到 0；
  不写 `veil` 时仍按 0.72。
- `opacity` 0.2～1，`blur` 0～24（px），`fit` 为 `cover` 或 `contain`，`focusX` / `focusY` 0～100（%）。
- 图片放 `assets/images/`，PNG 或 JPEG，导入时会按最长边 2560 重编码；小纹理平铺感用小图配 `cover` 即可。

## 五、品牌、登录页与启动画面

- `brand.logo`：侧栏和关于页的 Logo，`assets/icons/` 下的 SVG 或 PNG。`brand.windowIcon`：窗口图标，PNG，宿主缩到 256×256。
- `login.background`：`image`（`assets/images/`）或 `video`（`assets/media/` 下的 mp4 / webm 列表，最多 4 个），
  `veil` ≥ 0.3。`login.tokens`：登录页自己的 `light` / `dark` 变量，只能用 tokens.md 里「登录页」列为「可用」的。
- `splash.media`：启动动画，视频或一张静态图；`splash.background.light` / `dark`：启动画面底色，只收字面颜色（不收 `var()`）。
- 登录页和启动画面是这台电脑上所有账号共用的外观，用户要在设置里单独选择「跟随当前主题」才会用上。

## 六、图标（`icons`）

```json
"icons": {
  "bySlot": { "composer.send": "assets/icons/send.svg" },
  "byName": { "Settings": "assets/icons/gear.svg" }
}
```

- SVG 图标按形状当遮罩用，颜色跟随界面文字色（PNG 图标原样显示，不跟随明暗变色，少用）：画成 `viewBox="0 0 24 24"` 的单色图形，只用 `path`、`circle`、`rect`、
  `line`、`polyline`、`polygon`、`ellipse`、`g`；`style`、`href`、`<use>`、`<image>`、脚本都会被删掉。SVG ≤ 64 KB；
  PNG 图标 ≤ 256 KB、边长 ≤ 256。最多 400 个图标。
- `bySlot` 换的是某一个位置的图标，优先于 `byName`。可用的图标位：
  `nav.chat`、`nav.kb`、`nav.skills`、`nav.automation`、`nav.issues`、`nav.team`、`nav.remoteControl`、`nav.settings`、
  `nav.logout`、`nav.accountMenu`、`titlebar.minimize`、`titlebar.maximize`、`titlebar.restore`、`titlebar.close`、
  `titlebar.search`、`titlebar.sidebarCollapse`、`titlebar.sidebarExpand`、`composer.send`、`composer.stop`、
  `composer.sendFocus`、`composer.thinking`、`composer.history`、`composer.attach`、`composer.voice`、
  `composer.selectorChevron`、`composer.optionChecked`、`chat.scrollToBottom`、`status.running`、`status.success`、
  `status.error`、`status.interrupted`、`tool.expand`、`tool.collapse`、`message.copy`、`message.copied`、
  `message.quote`、`message.fork`、`sidebar.newThread`、`sidebar.newProject`、`sidebar.pinned`、`sidebar.threadMore`、
  `sidebar.showMore`、`sidebar.showLess`、`sidebar.folderChevron`、`sidebar.threadSubagent`、`sidebar.threadFork`、
  `sidebar.threadBackup`、`modal.close`、`menu.more`、`page.search`、`page.searchClear`、`tab.close`、`tab.pinned`、
  `pane.hide`、`fileTree.expanded`、`fileTree.collapsed`、`files.search`、`files.openFolder`、`files.versions`、
  `files.refresh`、`screenshot.toolRect`、`screenshot.toolArrow`、`screenshot.toolText`、`screenshot.toolMosaic`、
  `screenshot.undo`、`screenshot.cancel`、`screenshot.done`。
- `byName` 按界面用到的 lucide 图标名整体替换（同名图标出现在多处时一起换），例如 `Send`、`Settings`、`Search`、
  `Plus`、`X`、`Check`、`Copy`、`Trash2`、`Folder`、`FileText`、`Terminal`、`MessageSquare`、`Bot`、`Sparkles`。
  名字和图标位只能用字母、数字、`.`、`_`、`-`；界面没用到的名字不报错，只是不生效。

## 七、素材与包的限制

| 文件 | 位置 | 限制 |
| --- | --- | --- |
| `manifest.json` | 根目录 | UTF-8，≤ 256 KB |
| `preview.png` | 根目录 | 导入弹窗和主题列表的预览，≤ 1280×800，建议 640×400 |
| `icon.png` | 根目录 | 主题图标，正方形，≤ 512×512 |
| 背景图 | `assets/images/` | PNG / JPEG，单张原图 ≤ 20 MB |
| 图标、Logo | `assets/icons/` | SVG / PNG |
| 字体 | `assets/fonts/` | woff2 / ttf / otf，最多 2 个 |
| 视频 | `assets/media/` | mp4 / webm，超过 100 MB 会提醒 |

- 文件名只用小写字母、数字、`.`、`_`、`-`；格式按文件头识别，扩展名写错也会被拒。
- 整包最多 400 个文件。`.js`、`.html`、`.css` 等任何其他扩展名都会导致整包被拒（`theme_pack` 只收上表里的位置，
  别的文件不会进包）。
