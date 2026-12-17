# IndexTTS Studio（StablEdge Plugin）

由 StablEdge Host 自动部署并托管本机 IndexTTS2，提供：

- 参考音频音色克隆；
- 情感参考音频与情感文本描述；
- 情感强度；
- 可选目标时长（FFmpeg `atempo` 后处理）；
- 播放与 WAV 导出；
- Agent 参数准备和用户确认后的生成动作。

## 架构边界

`.seplugin` 继续保持小型和可审计；首次点击“自动部署”后，Host 将固定 revision 的源码、
独立 Python/uv 环境、模型与 FFmpeg 运行时下载到
`{user_root}/runtime/ai/com.stabledge.index-tts/`。这些大文件受设置页
“AI 运行时存储预算”约束，不进入插件包：

```text
Workspace UI
  └─ Workspace Bridge（无网络权限）
       └─ Host AiRuntimeService
            ├─ 安装任务 / 预算 / 取消 / 生命周期
            └─ 随机 loopback 端口 + 内存令牌
                 └─ stabledge_indextts_api.py + IndexTTS2
```

连接器强制只监听 loopback；访问令牌只存在 Host 内存中，不下发 iframe、不写入 KV、
不发布到 Agent snapshot。参考音频经插件私有 blob 交给 Host，合成结果也通过同源 blob 返回。

## 部署运行时（不含模型）

1. 在“设置 → 存储”设置 AI 运行时预算。IndexTTS 建议至少预留 32 GiB。
2. 打开插件，阅读并确认 bilibili 模型许可。
3. 点击“部署运行时”；可关闭页面，Host 任务会继续执行。
4. 按下一节把模型放进模型文件夹。
5. 两者齐备后点击“启动”，模型健康检查通过即可生成。

当前连接器核对的上游 revision：
`13495845e3028f0bb6ca1462ad22aa0e76349e40`。上游接口变化后应先复测再升级。
模型仓库固定 revision：`740dcaff396282ffb241903d150ac011cd4b1ede`。

## 模型由用户自管

模型（约 5.9 GB）**不随部署下载**。原因是实测中它是整条链路上最脆弱的一环：
代理/VPN 会把长连接掐成“Established 但零字节”，`hf_xet` 与 `git` 都会因此挂成
僵尸态（进程存活、零 CPU、零写入），而一次中断会连带浪费前面已装好的 8 GB 依赖。
浏览器和下载工具在这件事上比安装脚本可靠得多：有断点续传、有分流规则、失败可见。

流程：点击“打开模型文件夹”，把下载好的文件放进去，回到插件点“重新检查”。
目录固定为 `{user_root}/runtime/ai/com.stabledge.index-tts/model/`，卸载运行时会
一并删除。缺失哪些文件会直接列在面板上，判定清单与连接器的
`REQUIRED_MODEL_FILES` / `REQUIRED_QWEN_FILES` 一致。

面板上直接给出下载入口，不用自己找链接：

- 「镜像站（推荐）」/「HuggingFace」/「ModelScope」三个按钮由 Host 在系统浏览器
  打开对应页面（前两个锁定到已核对的 revision）。插件 iframe 是
  `sandbox="allow-scripts"`，自己开不了外链，因此走 `runtime.open_model_source`
  由 Host 代打开；**插件只能传来源枚举名，URL 由 Host 拼**，不构成"打开任意链接"的能力。
- 「复制下载命令」把现成的 `hf download` 命令（含镜像 endpoint、pin 住的 revision
  和目标目录）拷到剪贴板，粘进终端即可。仓库/revision/目录都取自 Host 状态
  （`model_repo` / `model_revision` / `model_dir`），UI 里不再写第二份 sha。

命令行等价形式：

- 国内镜像（推荐）：`HF_ENDPOINT=https://hf-mirror.com hf download IndexTeam/IndexTTS-2 --revision 740dcaff396282ffb241903d150ac011cd4b1ede --local-dir <模型文件夹>`；
- HuggingFace：去掉上面的 `HF_ENDPOINT`；
- ModelScope：`modelscope download --model IndexTeam/IndexTTS-2 --local_dir <模型文件夹>`。

面板上的“尝试自动下载”是可选项：走 `hf-mirror.com` 镜像，挂了停滞看门狗
（5 分钟无字节增长即杀掉重试，最多 3 次，断点续传）。它失败不影响已部署的运行时，
可以随时改回手动放置。

## 时长控制说明

IndexTTS2 当前公开代码尚未开放论文所述的模型原生时长控制。插件的“目标时长”使用 FFmpeg
`atempo` 对自然生成结果做后处理：

- 托管环境通过 `imageio-ffmpeg` 提供隔离的 FFmpeg，不依赖系统 PATH；
- 仅允许自然时长的 `0.25–4.0` 倍范围；
- 尽量保持音高，但不能保证严格口型同步；
- 不填写目标时长时返回模型自然时长。

## 许可证与声音权利

IndexTTS2 使用自定义 **bilibili Model Use License Agreement**，并非 MIT/Apache。
许可证副本见 `payload/resources/INDEXTTS-LICENSE.txt`。部分组织规模、收入或使用场景可能需要
额外授权，请以中文许可证为准，必要时联系 `indexspeech@bilibili.com`。

本插件不授予任何声音、录音或人格权。使用者必须确保：

- 已获得参考声音和录音的合法授权；
- 不用于冒充、诈骗、诽谤、隐私侵害或其他违法用途；
- 不将生成结果误导性地表示为真实人物本人陈述；
- 遵守 IndexTTS2 许可证及当地法律。

## 开发与打包

```powershell
cd stabledge_desktop
npm run plugin:pack -- ./plugin/com.stabledge.index-tts
npm run plugin:validate -- ./plugin/com.stabledge.index-tts
```

输出：

```text
dist/plugins/com.stabledge.index-tts-0.1.0.seplugin
```
