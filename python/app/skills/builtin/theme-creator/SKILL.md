---
name: theme-creator
description: "制作 StablEdge 主题包（.sdt）：用户想换界面配色、圆角、字号、背景图、图标或登录页外观，想「做一套主题」「把界面改成某种风格」，或要修改、重做现有主题时使用。按白名单写 manifest.json 和素材，用 theme_pack 打包并检查，用 theme_open_preview 让用户在宿主弹窗里预览；导入、应用、退回只能由用户自己点。"
progressive:
  always:
    - rules
    - workflow
resources:
  - path: references/tokens.md
    role: reference
  - path: references/design-guide.md
    role: reference
  - path: templates/manifest.json
    role: template
---

# StablEdge 主题制作

## 守则 {#rules}

- 你不能导入、应用或退回主题，也不能替用户点导入弹窗。`theme_open_preview` 只是让宿主弹出导入确认弹窗，
  用户在弹窗里点「导入」或「导入并应用」才会生效；退回在「设置 › 通用 › 主题」里由用户点「恢复官方主题」
  或应用别的主题。不要声称主题「已应用」「已生效」。
- 主题只是数据：`manifest.json` 加图片、SVG / PNG 图标、字体、视频。不写 CSS、JS、HTML，manifest 里任何字符串
  都不能出现 `http:`、`https:`、`file:`、`data:`、`javascript:`、`blob:`、`//`；资源只写包内相对路径。
- 只用白名单里的变量（`references/tokens.md`），不在白名单的会被丢弃。长度一律写 `px`，颜色写十六进制或
  `rgba()`；`--wna-primary`、`--surface`、`--fg`、`--fg-muted`、`--on-accent` 这五个参与对比度检查的变量要写
  字面颜色，或者把它们 `var()` 引用的变量也写进同一模式，否则宿主算不出对比度、按未达标处理。
- 对比度护栏（明暗分别算，`base` 是 `both` 时两套都算）：`--fg` 在 `--surface` 上 ≥ 4.5，`--on-accent` 在
  `--wna-primary` 上 ≥ 4.5，`--fg-muted` 在 `--surface` 上 ≥ 3。未达标只标红、不拦导入，但交付前必须修到达标。
  注意官方明色的白字配 `#1677ff` 只有约 4.07，换主色时别照抄。
- 三个工具是延迟工具：如果当前工具列表里没有 `theme_inspect_current` / `theme_pack` / `theme_open_preview`，
  用 `call_deferred_tool(name, arguments)` 调用（需要完整参数说明时先 `tool_search`）。
- 只在用户给的工作区里建源目录和包；不要动用户已导入主题的存储目录。

## 制作流程 {#workflow}

1. **问清楚**：风格关键词、偏亮还是偏暗（决定 `base`：`light` / `dark` / `both`，默认 `both`）、主色、
   要不要背景图、圆角偏方还是偏圆、字号要不要放大。用户只给了一句话时，自己定一版再请用户看预览。
2. **看现状**：调 `theme_inspect_current` 看用户当前主题（官方主题时 `active` 为空）和白名单；要改现有主题就以
   它的 manifest 为起点。需要默认值时读
   `skill(action='read_file', skill_name='theme-creator', path='references/tokens.md', action_name='读取主题变量表')`。
3. **建源目录**：例如 `<工作区>/themes/<主题英文名>/`，从模板起步：
   `skill(action='read_file', skill_name='theme-creator', path='templates/manifest.json', action_name='读取主题模板')`，
   改好后用 `text_file` 写成 `manifest.json`。配色、圆角、背景图、图标的写法见 `references/design-guide.md`。
   源目录只会收 `manifest.json`、`icon.png`、`preview.png` 和 `assets/images|icons|fonts|media/` 下的文件。
4. **画素材**（可选）：背景图、预览图、主题图标可以用 Python（Pillow）生成，或用户提供的图片；预览图建议
   640×400 的 `preview.png`，主题图标是正方形 `icon.png`（≤ 512×512）。
5. **打包检查**：`theme_pack(source_dir=源目录, output_path=源目录旁的 <名>.sdt)`。看返回的 `errors`（必须清零）、
   `contrastFailed`（应清零）、`droppedTokens` / `droppedFiles`（说明写错了名字或放错了位置）、`warnings`。
   改了就重新打包，直到 `ok` 为真且对比度全部达标。
6. **请用户预览**：`theme_open_preview(path=包路径)`，告诉用户弹窗里能切换明暗看效果，满意就点「导入并应用」；
   不满意就说哪里要改，你改源目录后重新打包、重新预览。之后想退回，到「设置 › 通用 › 主题」点「恢复官方主题」。
7. **交付**：说明主题的风格、改了哪些部分、对比度数据，以及 `.sdt` 文件的位置（可以发给别人导入）。

## 修改已有主题 {#editing}

- 用户导入过的主题可以在「设置 › 通用 › 主题」里导出成 `.sdt`；它是 zip，解压到工作区就是源目录。
- `manifest.json` 的 `id` 保持不变、`version` 往上加，用户导入时弹窗会问「更新已导入的版本」还是「另存为一个新主题」。
- 示例主题（暖纸、深夜高对比）由宿主内置，不能删，但可以照着它们的写法改出自己的版本。

## 排错 {#troubleshooting}

| 现象 | 原因与处理 |
| --- | --- |
| `UI_THEME_MANIFEST_INVALID` | 字段名写错或多写了字段（每一层都不收未知字段），或取值超出范围；按 `errors[].path` 改 |
| `UI_THEME_EXTERNAL_LINK` | 某个字符串里有 `http:`、`//` 之类的外链写法；资源只写包内相对路径 |
| `UI_THEME_ASSET_MISSING` | manifest 引用的文件不在源目录的 `assets/` 对应子目录里 |
| `UI_THEME_TOKEN_MONOTONIC` | 圆角 `--radius-xs` 到 `--radius-3xl` 没有从小到大排 |
| `droppedTokens` 里有条目 | 变量不在白名单、取值语法不对或超出范围；`reason` 写了原因 |
| `droppedFiles` 里有条目 | 文件放错目录或扩展名不支持；见 `references/design-guide.md` 的素材表 |
| 对比度 `ratio` 为空 | 参与检查的变量引用了本模式没写、宿主也算不出的变量；改成字面颜色 |
| `UI_THEME_PATH_OUT_OF_SCOPE` | 源目录或输出路径落在受保护目录；换到用户的工作区里 |
| 预览弹窗没出现 | 宿主窗口可能被最小化；请用户切回 StablEdge 主窗口，再调一次 `theme_open_preview` |
