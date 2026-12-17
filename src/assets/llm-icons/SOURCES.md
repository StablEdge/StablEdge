# llm-icons 来源登记

模型品牌图标（模型选择器、消息气泡、手机端模型列表）。注册表：`src/components/Chat/modelSelectorBranding.tsx`
的 `ICON_BY_PREFIX` / `COMPANY_BY_PREFIX`，按 model_key 前缀匹配，未命中回退 lucide `Cpu`。

统一规范：单色、`fill="currentColor"`（或 `#000000`，由 `prepareSvg` 改成 currentColor）、根节点带
`width` / `height`（`prepareSvg` 改成目标尺寸）、无 metadata / title / 多余 group。2026-11-22 起新增的
图标统一 `viewBox="0 0 24 24"`。

## 2026-11-22 新增

| 文件          | 前缀 → 公司名       | 来源                                                                                                                                     | 版本 / 提交          | 许可证  | 处理                                                      |
| ------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------- | --------------------------------------------------------- |
| `xiaomi.svg`  | `mimo` → Xiaomi     | simple-icons `icons/xiaomi.svg`（<https://github.com/simple-icons/simple-icons/blob/develop/icons/xiaomi.svg>，`npm pack simple-icons`） | simple-icons 16.38.1 | CC0-1.0 | 去掉 `role` / `<title>`，加 `width` / `height`，path 原样 |
| `hunyuan.svg` | `hunyuan` → Hunyuan | @lobehub/icons-static-svg `icons/hunyuan.svg`（<https://github.com/lobehub/lobe-icons>，`npm pack @lobehub/icons-static-svg`）           | 1.105.0              | MIT     | 去掉 `style` / `<title>`，path 原样，保留 evenodd         |
| `gemini.svg`  | `gemini` → Gemini   | @lobehub/icons-static-svg `icons/gemini.svg`                                                                                             | 1.105.0              | MIT     | 同上                                                      |

前缀依据：model-hub `migrations/094_publish_mimo_v26_family.sql` 发布的 model_id 是
`mimo-v2.6-pro` / `mimo-v2.6-flash` / `mimo-v2.6-pro-ultraspeed`（provider `mimo`），桌面端与 python 侧都没有
`xiaomi-` 开头的 key，所以只登记 `mimo`。`gemini-3.7-flash` 等见 model-hub migrations；`hunyuan` 目前各仓库都没有
真实 key，按腾讯混元官方模型名（`hunyuan-*`）登记。

## 2026-12-17 换掉来源不明的图标

2026-11-22 之前入库的 `claude`、`deepseek`、`doubao`、`kimi`、`minimax`、`openai`、`qwen`、`vip`、`zai`
入库时没登记来源。2026-12-17 拿 `path` 和 @lobehub/icons-static-svg 1.0.0–1.107.0、simple-icons
5.24.0–16.41.0 的各版本逐个比对：只有 `doubao` 对得上，其余 8 个查不到来源（`vip`、`zai` 是 iconfont.cn
导出的格式，原作者不明），按本目录的收图规则不该收，当天全部换掉。

| 文件           | 前缀 → 公司名   | 来源                                                                                    | 版本 / 提交                                             | 许可证       | 处理                                                     |
| -------------- | --------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------ | -------------------------------------------------------- |
| `doubao.svg`   | `doubao` → 豆包 | @lobehub/icons-static-svg `icons/doubao.svg`（<https://github.com/lobehub/lobe-icons>） | 1.0.0 至 1.107.0 的 `path` 都一致                       | MIT          | 旧的统一格式处理（1024 画布加 `transform`），`path` 原样 |
| `claude.svg`   | `claude`        | @lobehub/icons-static-svg `icons/claude.svg`                                            | 1.105.0（`npm pack @lobehub/icons-static-svg@1.105.0`） | MIT          | 去掉 `<title>` 和根节点 `style`，其余原样                |
| `deepseek.svg` | `deepseek`      | @lobehub/icons-static-svg `icons/deepseek.svg`                                          | 1.105.0                                                 | MIT          | 同上                                                     |
| `kimi.svg`     | `kimi`          | @lobehub/icons-static-svg `icons/kimi.svg`                                              | 1.105.0                                                 | MIT          | 同上                                                     |
| `minimax.svg`  | `minimax`       | @lobehub/icons-static-svg `icons/minimax.svg`                                           | 1.105.0                                                 | MIT          | 同上                                                     |
| `openai.svg`   | `gpt`           | @lobehub/icons-static-svg `icons/openai.svg`                                            | 1.105.0                                                 | MIT          | 同上                                                     |
| `qwen.svg`     | `qwen`          | @lobehub/icons-static-svg `icons/qwen.svg`                                              | 1.105.0                                                 | MIT          | 同上                                                     |
| `zai.svg`      | `glm`           | @lobehub/icons-static-svg `icons/zai.svg`                                               | 1.105.0                                                 | MIT          | 同上                                                     |
| `vip.svg`      | 专属模型角标    | StablEdge 自绘的四角星（一条 `path`），不取自第三方                                     | 2026-12-17                                              | 随本项目许可 | —                                                        |

前缀见 `src/features/model-branding/brandIcons.ts` 的 `BRAND_ICON_BY_ID`。lobe-icons 1.105.0 包的 sha256：
`2015bfe2a4d525d360d209b8657283b732f79d9ba3bd4b6e1aeb0231e1eacced`。
