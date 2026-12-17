# app-brand-icons 来源登记

「在哪里打开」菜单里显示的应用品牌图标（文件右键菜单、产物卡片的打开方式）。注册表：
`src/features/app-open/appBrandIcons.ts`；取图脚本：`scripts/fetch-app-brand-icons.mjs`。

统一处理（脚本里的 `normalize`）：去掉 `<title>`，根节点去掉原有 `fill` / `width` / `height`，加上
`fill="currentColor" width="24" height="24" aria-hidden="true" focusable="false"`；`path` 原样不动。

图标许可证只管图形文件本身。名称和标志的商标权仍归各公司或项目，这里只用来认出是哪个应用，不改形，
也不暗示合作或认可。

## SVG：全部来自 simple-icons（CC0-1.0）

来源：<https://github.com/simple-icons/simple-icons>，`npm pack simple-icons@<版本>` 后取
`package/icons/<文件名>`。2026-12-17 按 `path` 与各版本包内原文逐个比对过，下表的版本里都完全一致。

| 文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 来源文件                    | 版本                                                | 许可证  | 处理   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------- | ------- | ------ |
| `7zip`、`androidstudio`、`apifox`、`arc`、`arduino`、`brave`、`clion`、`cursor`、`datagrip`、`dbeaver`、`docker`、`eclipseide`、`figma`、`firefox`、`github`、`gnuemacs`、`goland`、`googlechrome`、`insomnia`、`intellijidea`、`iterm2`、`libreoffice`、`mysql`、`neovim`、`notepadplusplus`、`notion`、`obsidian`、`onlyoffice`、`opera`、`phpstorm`、`postman`、`pycharm`、`rider`、`safari`、`sketch`、`sourcetree`、`sublimetext`、`torproject`、`trae`、`vim`、`vivaldi`、`vlcmediaplayer`、`vscodium`、`warp`、`webstorm`、`wechat`、`windsurf`、`xcode`、`zedindustries` | 同名 `icons/<文件名>.svg`   | 16.36.0（2026-10-26 取图时的 latest）               | CC0-1.0 | 见上文 |
| `tencentqq`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `icons/tencentqq.svg`       | 11.15.0 至 13.21.0（之后改名为 `qq.svg`，图形不变） | CC0-1.0 | 见上文 |
| `adobeacrobatreader`、`adobeillustrator`、`adobephotoshop`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 同名 `icons/<文件名>.svg`   | 5.24.0 至 13.21.0（14.0.0 起上游已删除）            | CC0-1.0 | 见上文 |
| `microsoftedge`、`microsoftexcel`、`microsoftpowerpoint`、`microsoftword`、`visualstudiocode`、`windowsterminal`                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 同名 `icons/<文件名>.svg`   | 5.24.0 至 12.4.0（13.0.0 起上游已删除）             | CC0-1.0 | 见上文 |
| `microsoftoffice`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `icons/microsoftoffice.svg` | 5.24.0 至 9.21.0（10.0.0 起上游已删除）             | CC0-1.0 | 见上文 |

上游删掉 Adobe 和微软系图标，是因为品牌方的要求，不是许可证变了：已经发布的版本仍是 CC0-1.0。我们只把
它们当作「用哪个应用打开」的识别标使用，品牌方要求时随时换成通用图标。

## PNG：不进 Me 公开源码

`bandizip`、`beyondcompare`、`browser360`、`dingtalk`、`feishu`、`foxit`、`qqbrowser`、`sumatrapdf`、
`typora`、`wecom`、`winrar`、`wps`、`xmind` 这 13 个 PNG 是从各家官网 favicon 转成的 32px 图，没有单独的
许可证，Me 公开导出时整批剥离（见 `export/me-strip.list` 的 `[strip]`），公开仓库里没有这些文件，
从公开源码编出来的 Me 对这些应用不显示内置品牌图标。
