# provider-logos 来源登记

StablEdge Me 模型配置页（设置 › 模型 › 添加模型服务商）的服务商 logo。注册表：
`src/features/me-core/providerLogos.ts`，按核心预设的 `logo` 键取图标，未登记的回退通用插头图标。

和另外两个图标目录的分工：

- `llm-icons/`：单色，按 model_key 前缀认「模型是谁家的」（模型选择器、消息气泡）；
- `deploy-icons/`：单色，按接入预设 id 认部署方案。Ollama、llama.cpp、LocalAI 三个直接复用这里的文件，不再拷一份；
- 本目录：服务商列表用的 logo，品牌有彩色版的用彩色版（文件名带 `-color`），其余单色跟随 `currentColor`，深色主题自动变白。

收图规则同 `deploy-icons/SOURCES.md` 第 3 条：只取 @lobehub/icons-static-svg（MIT）、simple-icons（CC0）
或项目仓库自带 logo（看仓库 LICENSE），许可证不清楚的不收。图标许可证只管图形文件本身；名称和标志的商标权
仍归各公司或项目，这里只作服务商的识别标，不改形、不暗示合作。

## 2026-12-09 新增

全部来自 @lobehub/icons-static-svg 1.105.0（<https://github.com/lobehub/lobe-icons>，MIT），取法
`npm pack @lobehub/icons-static-svg@1.105.0` 后取 `package/icons/<文件名>`，入库前与包内原文逐个比对过哈希。
处理：去掉 `<title>` 和根节点 `style`，其余原样（path、颜色、`fill-rule` 都不动；根节点保留 `width` / `height`
交给 `prepareSvg` 改尺寸）。

预设里的 `logo` 键就是文件名去掉 `.svg`（例如 `deepseek-color`）。

| 文件 / logo 键         | 服务商            | 包内原文件                   |
| ---------------------- | ----------------- | ---------------------------- |
| `lmstudio.svg`         | LM Studio         | `icons/lmstudio.svg`         |
| `vllm-color.svg`       | vLLM              | `icons/vllm-color.svg`       |
| `xinference-color.svg` | Xinference        | `icons/xinference-color.svg` |
| `deepseek-color.svg`   | DeepSeek          | `icons/deepseek-color.svg`   |
| `qwen-color.svg`       | 通义千问          | `icons/qwen-color.svg`       |
| `openai.svg`           | OpenAI            | `icons/openai.svg`           |
| `anthropic.svg`        | Anthropic         | `icons/anthropic.svg`        |
| `kimi-color.svg`       | Kimi              | `icons/kimi-color.svg`       |
| `zhipu-color.svg`      | 智谱              | `icons/zhipu-color.svg`      |
| `doubao-color.svg`     | 豆包              | `icons/doubao-color.svg`     |
| `minimax-color.svg`    | MiniMax           | `icons/minimax-color.svg`    |
| `newapi-color.svg`     | New API / One API | `icons/newapi-color.svg`     |

## 2026-12-13 新增

同一来源、同一取法（@lobehub/icons-static-svg 1.105.0，包内原文 sha256 `ae671cc8…026bca`）。lobe-icons 没有彩色版，用单色。

| 文件 / logo 键   | 服务商     | 包内原文件             |
| ---------------- | ---------- | ---------------------- |
| `openrouter.svg` | OpenRouter | `icons/openrouter.svg` |

复用 `deploy-icons/` 的：`ollama.svg`、`llamacpp.svg`、`localai.svg`（logo 键 `ollama`、`llamacpp`、`localai`），
来源见那边的登记。`generic`（自定义服务商）和没登记的键用通用插头图标（`shared/ui/icons` 的 `Plug`），不是品牌图。
