# 架构选择与最小落地

仅在确定插件形态、创建目录或开始实现时读取本分册。

## 1. 先选最小架构

按当前需求选择，不为“未来可能需要”预申请能力：

| 需求 | 采用 |
| --- | --- |
| 面板、表单、看板、可视化 | Plugin Workspace |
| 独立窗口、桌面悬浮窗、一级导航整页、信息条状态 | Workspace + 出现位置声明（`windows-surfaces.md`）。被单实例窗口引用的 Workspace 默认没有面板、入口直接开窗；要面板和窗口并存，窗口写 `launch: "panel"` |
| 插件私有解析、转换、后台计算 | Plugin Worker |
| 多插件共享且版本独立的重型能力 | Global Worker Service |
| Agent 读取或修改当前插件状态 | Workspace + 包内 Agent Skill |
| 没有界面，只让 Agent 调用插件的能力 | Plugin Worker + 包内 Agent Skill（用户要在「插件」菜单点亮或设为常驻，见 `agent-interactions.md` 第 11 节） |
| 小型设置和索引 | `storage.kv` |
| 文档、图片、音视频和大型状态 | `storage.blob` |
| 外部 HTTP API | Surface `net.fetch` 或 Worker `host.net.fetch` |
| USB/串口/设备 SDK | 受控 Worker/Service；当前无通用浏览器 USB Bridge |
| 持续高频数据流 | Worker 聚合后有界推送；当前 Bridge 不是行情总线 |

推荐演进顺序：Workspace → Plugin Worker → Global Worker Service。纯展示插件不要创建
占位 Worker；可绑定 Agent 的 Workspace 也不需要 Worker，权限的 `worker` 字段写 `"host"` 即可
（见 `manifest.md`「Workspace + Worker 源码清单」后的说明）。

第一次做插件、或要做一个同时带界面、Worker、Agent 联动和独立窗口的插件时，先照 `walkthrough.md`
从头到尾做一遍，再按需要查其他分册。

## 2. 开始前只确认会改变架构的信息

从上下文推断已有答案，只在缺失会导致不同架构时询问：

- 不可变 `plugin_id`、产品名、目标平台、最低 StablEdge 版本；
- 是否需要 Workspace、Topbar、独立窗口 / 悬浮窗 / 整页 / 信息条、Worker、Global Service；
- 是否需要 Agent 读取、写入、主动触发或截图；
- 是否需要外部网络、本地 loopback、文件导入导出或设备数据；
- 数据规模、更新频率、持久化和离线要求；
- 发布来源与是否需要 trusted Worker。

## 3. 标准源码目录

只创建实际需要的目录：

```text
my-plugin/
├── plugin.json
└── payload/
    ├── ui/
    │   ├── index.html
    │   ├── app.js
    │   └── styles.css
    ├── i18n/
    │   ├── zh-CN.json
    │   └── en-US.json
    ├── resources/
    │   └── icon.png        # 必需：200×200 PNG，≤ 500 KiB
    ├── agent/
    │   └── SKILL.md        # 只在 Agent 要操作插件时才建（见 SKILL.md 当前规则 8）
    └── worker/
        └── main.mjs
```

所有包内入口和运行资源必须位于 `payload/`，并进入最终 `plugin.json.files`。不得把
`node_modules`、构建缓存、测试数据、密钥或本机绝对路径放入包。

## 4. 创建路径

插件创建模式会在用户工作区现场生成目录与文件：直接创建 `plugin.json` 与 `payload/`，
按 `manifest.md`、`workspace-agent.md` 和所需能力分册实现。分册里的示例清单与代码就是起点，
不依赖任何外部模板、脚手架或命令行工具。主题样式（`--se-*` 变量、`.se-*` 组件、body 默认
字体与底色）由宿主自动注入，不需要自己写或复制；`styles.css` 只写布局，并遵守
`workspace-agent.md`「插件 UI 主题与视觉」。

- 目标目录已存在且非空时先确认，不覆盖用户文件；
- `plugin.json` 的 `files` 写 `{}`、不写签名字段，由 `plugin_pack` 重建哈希；
- 必须生成 200×200 的 `payload/resources/icon.png`；
- 不要要求用户手工复制 Skill 目录，也不要把分册文件写进插件目录。

## 5. 最小实现顺序

1. 写最小 UI 并等待 `stabledgePlugin.ready()`。
2. 按 Manifest v3 声明贡献、Worker 和最小权限。
3. 依据数据规模选择 KV/Blob，禁止先写后迁移的无界单 Key。
4. 如绑定 Agent，先定义 snapshot 与稳定 action，再写包内 Agent Skill。
5. 如需 Worker，先定义业务 operation，再实现握手、取消、超时和 Host Broker。
6. 完成插件私有 I18N，不向主应用语言包写产品文案。
7. 校验封闭文件集、哈希、权限和安装预览。
8. 通过真实打包工具生成产物；没有打包能力时明确只完成源码。

## 6. 架构完成判据

- 每项能力都有对应 Manifest 声明和用户授权路径；
- UI 不直接访问 OS 路径、裸网络、Tauri API 或主应用内部状态；
- Worker 不得到绝对路径、长期凭据或未授权 socket；
- 持久化、外部数据和 Agent 路径均有失败/撤权/重开恢复策略；
- 不存在只为权限归属却宣称可调用业务方法的假 Worker；
- 文档与实现以当前 Schema、SDK 和 Host 校验为准。
