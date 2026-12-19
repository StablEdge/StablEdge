---
name: stabledge
description: "StablEdge 官方使用与排障手册。用户问 StablEdge 怎么用、某个功能在哪、某项设置是什么意思或该怎么改、有哪些对话模式该选哪个、子代理 / 任务中心 / 知识库 / 能力中心 / 远端控制怎么用，或者遇到报错、错误码、启动失败、更新失败、工具或沙箱失败、连接器掉线时使用；Agent 自己碰到 StablEdge 的报错需要判断原因和引导用户时也用它。只说明和引导，不替用户改设置或切模式。"
progressive:
  always:
    - rules
    - overview
resources:
  - path: references/modes-agent-lite.md
    role: reference
  - path: references/modes-agent-complex.md
    role: reference
  - path: references/modes-chat.md
    role: reference
  - path: references/modes-plan.md
    role: reference
  - path: references/modes-task.md
    role: reference
  - path: references/modes-focus.md
    role: reference
  - path: references/modes-subagents.md
    role: reference
  - path: references/settings-general.md
    role: reference
  - path: references/settings-agent.md
    role: reference
  - path: references/settings-memory.md
    role: reference
  - path: references/settings-browser.md
    role: reference
  - path: references/settings-connect.md
    role: reference
  - path: references/settings-data.md
    role: reference
  - path: references/settings-system-advanced.md
    role: reference
  - path: references/settings-linux.md
    role: reference
  - path: references/capabilities-workspace.md
    role: reference
  - path: references/capabilities-modules.md
    role: reference
  - path: references/troubleshooting-startup-update.md
    role: reference
  - path: references/troubleshooting-chat-agent.md
    role: reference
  - path: references/troubleshooting-tools-sandbox.md
    role: reference
  - path: references/troubleshooting-connect-extensions.md
    role: reference
  - path: references/troubleshooting-linux.md
    role: reference
---

# StablEdge 使用与排障手册

## 使用守则 {#rules}

- 先核实再回答：能用只读工具查到的真实状态（报错原文、错误码、文件、日志）先查，再下结论；不凭印象猜功能位置或原因。
- 引导用户时给出完整点击路径，写成「设置 › 分组 › 页」（例如「设置 › 模型与 Agent › 运行方式」），按钮和开关名照界面原文写。
- 你不能替用户改设置、切换对话模式、点确认卡或重启应用；只能说明区别、给出建议，告诉用户去哪里点。
- 本手册没写到的内容就说没写到，不要编造；需要细节时先读对应分册，再回答：
  `skill(action='read_file', skill_name='stabledge', path='references/<分册>.md', action_name='读取 StablEdge 手册')`。
- 回答先给结论（推荐什么、问题出在哪），再给步骤；错误码原样引用，方便用户反馈给技术支持。
- 先看用户用的是什么系统：Linux 上先读 `settings-linux`、`troubleshooting-linux` 两册，和其他分册说法不一致时以 Linux 分册为准。

## 模式总览 {#overview}

模式在输入框上方的模式选择器里切换，按对话分别记忆；同一条对话切换模式不丢历史。

| 模式 | 一句话 | 能否改文件 / 执行命令 |
|---|---|---|
| Agent Lite（默认） | 直接执行；复杂研究型任务会自动进入多 Agent | 能 |
| Agent Complex | 先拆解 todo 清单，逐项执行并验收，最后给出交付总结 | 能 |
| 对话 | 只读问答 | 不能 |
| 计划 | 仅生成方案和 Todo，等待确认 | 确认前不能 |
| 任务 | 在对话里搭建自动化任务，搭好后一键保存到任务中心 | 只改任务图、试运行 |
| 专注 | 盯着窗口或屏幕，有变化时按要求处理 | 能 |

子代理不是模式，是 Agent 模式里主 Agent 派出去的帮手，见 `subagents`。

## 怎么选模式 {#choose}

按用户意图对应到模式，再读该模式分册确认细节：

- 只想问问题、看文件、讨论，不希望任何东西被改动 → 对话（`chat`）。
- 目标清楚、几步能做完 → Agent Lite（`agent-lite`）。
- 任务大、要跨很多轮工具调用、每一步都想有验收 → Agent Complex（`agent-complex`）。
- 方向还没定，想先看完整方案再拍板 → 计划（`plan`）。
- 想把一段流程固化下来，以后手动或定时反复跑 → 任务（`task`）。
- 想让 Agent 守着某个画面或日志，有变化时自动处理 → 专注（`focus`）。

## Agent Lite {#agent-lite}

缺省模式、全量工具、成本最低；分册：`references/modes-agent-lite.md`。

## Agent Complex {#agent-complex}

规划 → 逐阶段执行 → 独立验收 → 交付总结，以及离开时的放弃规则；分册：`references/modes-agent-complex.md`。

## 对话模式 {#chat}

只读问答能用哪些工具、遇到改动请求怎么处理；分册：`references/modes-chat.md`。

## 计划模式 {#plan}

方案卡的内容，以及卡上的「执行方案」「修改方案」；分册：`references/modes-plan.md`。

## 任务模式 {#task}

在对话里搭任务节点图、保存到任务中心，和对话定时的区别；分册：`references/modes-task.md`。

## 专注模式 {#focus}

盯显示器 / 窗口 / 终端 / 日志，触发规则、锁定与远端投送；分册：`references/modes-focus.md`。

## 子代理 {#subagents}

五种预设、只读与可写子代理、沙箱分支、后台运行与上限；分册：`references/modes-subagents.md`。

## 设置 › 通用 {#settings-general}

设置从标题栏「文件」菜单打开，共十组：通用、项目、模型与 Agent、记忆与提示词、浏览器、连接与账号、数据与存储、系统与插件、高级与诊断、关于。

通用组：语言与外观、主题、对话、岛、窗口与启动、通知六页的每一项（做主题交给内置技能 `theme-creator`）；分册：`references/settings-general.md`。

项目组只有全部项目、已归档对话两页：管理和删除项目（删除前有确认框）、找回已归档的对话。没有单独分册，细节以界面为准。

## 设置 › 模型与 Agent {#settings-agent}

模型、安全、联网、运行方式、子代理工作区五页；分册：`references/settings-agent.md`。

## 设置 › 记忆与提示词 {#settings-memory}

长期记忆、系统提示词补充、项目规则三页与各自上限；分册：`references/settings-memory.md`。

## 设置 › 浏览器 {#settings-browser}

搜索与常用网站、密码与身份、Agent 用浏览器、清除浏览数据；分册：`references/settings-browser.md`。

## 设置 › 连接与账号 {#settings-connect}

总览、代码托管账号、外部任务来源、密钥环境变量、SSH 服务器、派任务进来、任务同步（远端控制在左侧导航，不在这里，说明也在这本分册里）；分册：`references/settings-connect.md`。

## 设置 › 数据与存储 {#settings-data}

占用、位置、空间与清理、数据找回、危险操作；分册：`references/settings-data.md`。

## 设置 › 系统与插件、高级与诊断、关于 {#settings-system-advanced}

默认终端、打开方式、插件、诊断、Skill 脚本沙箱联网、插件开发、检查更新；分册：`references/settings-system-advanced.md`。

## Linux 上的设置差异 {#settings-linux}

Linux 的数据目录、不显示的设置页、插件（标准包与预览包）、关窗与托盘、默认终端、低图形模式、Google Chrome 与网页标签、清除浏览数据、沙箱状态页、钥匙串、自动更新；分册：`references/settings-linux.md`。

## 工作区与输入框 {#capabilities-workspace}

三栏工作区、输入框（`/` 技能、`@` 同事）、编辑器分屏、快捷键、安全档菜单、帮助菜单（整体导览 / 本页导览）；分册：`references/capabilities-workspace.md`。

## 功能模块 {#capabilities-modules}

左侧导航各模块：知识库、能力中心、任务中心、待办任务、团队、远端控制；分册：`references/capabilities-modules.md`。

## 排障：启动、升级与更新 {#troubleshooting-startup-update}

启动失败页的各类原因、升级界面、检查更新与下载安装失败、开机启动、打包日志；分册：`references/troubleshooting-startup-update.md`。

## 排障：对话与模型 {#troubleshooting-chat-agent}

聊天错误条的错误码与按钮、登录与企业权限、模型不可用、对话保存与中断、子代理对话报错；分册：`references/troubleshooting-chat-agent.md`。

## 排障：工具、文件与沙箱 {#troubleshooting-tools-sandbox}

工具参数、终端与密钥、Skill 脚本沙箱与联网、Office、知识库、浏览器、定时、规则文件、Git；分册：`references/troubleshooting-tools-sandbox.md`。

## 排障：连接与扩展 {#troubleshooting-connect-extensions}

远端控制各渠道、手机、MCP、Skill 安装、插件窗口、代码托管与 CI、派任务进来与任务同步；分册：`references/troubleshooting-connect-extensions.md`。

## 排障：Linux 专有问题 {#troubleshooting-linux}

支持的系统、安装卸载、应用内更新与报错码、关窗后找不到窗口、登录与钥匙串、Skill 脚本沙箱与 AppArmor、工作区落在应用数据目录里、Google Chrome 和专用 Chrome 窗口、Agent 操作不了用户正在看的网页、清除浏览数据失败；分册：`references/troubleshooting-linux.md`。
