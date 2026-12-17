# Fun-ASR Studio（com.stabledge.fun-asr）

由 StablEdge 托管部署 [Fun-ASR-Nano](https://github.com/QwenAudio/Fun-ASR) 的本地语音识别插件。

## 事实卡

- 模型：Fun-ASR-Nano-2512（0.8B 参数，模型文件约 3.7 GiB）
- 支持语言：中文（含 7 大方言、26 地区口音）、英文、日文；歌词/说唱识别
- 显存：GPU 推理约需 4 GiB（清单 `min_vram_gib: 4`）；CPU 可运行（更慢）
- 上游固定 revision：`53a56d80667320b44a7dd779f5bf8c024b6c30a8`
- 模型固定 revision：`272c57b82523ada6fd87095e955f8e29100979ab`

> 上游 vLLM 部署指南标注的"最低 8 GB / 推荐 16 GB+"是 vLLM 服务端引擎
> （KV cache 预分配）的门槛，不适用于本插件采用的 PyTorch 单请求推理路径。

## 跨平台部署差异（全部由清单声明驱动，宿主无平台特判）

| 平台                     | 设备推荐                              | torch 构建                      |
| ------------------------ | ------------------------------------- | ------------------------------- |
| Windows x86_64（NVIDIA） | GPU（`nvidia-smi` 探测 ≥ 4 GiB 显存） | `UV_TORCH_BACKEND=auto`（CUDA） |
| Windows x86_64（无卡）   | CPU                                   | `cpu` 索引                      |
| macOS（arm64 / x86_64）  | CPU（宿主在 macOS 不做 CUDA 探测）    | `cpu` 索引（官方 mac 轮子）     |

Linux 桌面目前不在宿主平台白名单内（`windows-x86_64` / `macos-aarch64` /
`macos-x86_64`），宿主发布 Linux 版本后本插件只需在 `platforms` 中追加声明。

## 与 IndexTTS 插件的差异点

- 上游仓库没有 `pyproject.toml`，清单以 `python.requirements: "requirements.txt"`
  声明为 requirements 项目，宿主改走 `uv venv` + `uv pip install -r`。
- 响应为 `kind: json`（转写文本直接回传），不落 blob。
- 无合规确认位：转写不涉及声音克隆授权。

## torch / torchaudio 版本硬 pin（0.1.1）

上游 `requirements.txt` 用 `torch>=2.9.0` / `torchaudio>=2.9.0` 浮动版本，
`UV_TORCH_BACKEND` 只把 torch 本体重定向到了 CUDA 索引，torchaudio 会解析到
PyPI 上更新的 CPU wheel（实测装出 `torch 2.9.0+cu129` + `torchaudio 2.11.0+cpu`），
两者原生 ABI 不匹配，`import funasr` 在加载 `_torchaudio.pyd` 时直接
`WinError 127` 崩溃。因此清单 `python.packages` 中硬 pin `torch==2.9.0` +
`torchaudio==2.9.0`：该步骤在 requirements 之后执行，会把 torchaudio 校正回
与 torch 同版本；GPU 安装下 `2.9.0+cu129` 已满足 `==2.9.0` 不会被降级。

## 已知边界

- 超过 2 分钟的音频会在 companion 内自动分段：优先检测并移除连续至少 1 秒的
  静音气口，每段最长 60 秒；没有合适气口时按时长均匀分段。各段串行推理后按顺序
  合并文本，避免整段长音频进入 Nano 模型导致卡死。
- 长音频解码使用固定版本的 SoundFile，不调用 torchaudio 2.9 的可选 TorchCodec
  后端；避免运行时未安装 TorchCodec 时直接返回 `ImportError`。
- 当前使用能量阈值切分而非独立 FSMN-VAD 模型，不新增模型下载与显存占用。
- UI 可把长音频切块边界导出为粗粒度 SRT；这不是词级时间对齐。
- Nano checkpoint 不输出可靠时间戳与说话人分离，因此说话人模式只展示能力边界，
  不伪造 speaker。
- Agent 可通过宿主通用 `plugin_workspace.attach_file` 文件摆渡选择音频；宿主仍执行
  本工作区 `drops`、绑定与文件授权校验，插件和模型上下文都看不到 OS 路径。
