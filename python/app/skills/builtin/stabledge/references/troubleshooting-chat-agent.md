# 排障：对话与模型

对话出错时，消息下方会出现错误条，显示中文说明。错误条按错误码给出按钮：

- 「刷新模型」「新建对话」「重试」三者之一，或只有「关闭提示」。
- 另外都有「复制错误详情」「下载错误详情」，用户反馈问题时让他附上。

Agent 自查顺序：

1. 先看错误码，按下表定位。
2. 看是不是只有这一条对话出问题；换一条新对话能否复现。
3. 看是否刚切换过账号、模型或模式。

## 错误条：按「刷新模型」处理

| 错误码 | 界面说明 | 引导 |
|---|---|---|
| `MODEL_NOT_ASSIGNED` | 当前模型未分配给你 | 点「刷新模型」重新选；仍不行就联系企业管理员分配 |
| `MODEL_NOT_CALLABLE` | 当前模型暂不可调用 | 点「刷新模型」，换一个模型 |
| `MODEL_NOT_FOUND` | 当前模型已下线或不存在 | 点「刷新模型」后在输入框左下角重新选择 |

## 错误条：按「新建对话」处理

| 错误码 | 界面说明 | 引导 |
|---|---|---|
| `INVALID_TOOL_HISTORY` | 对话历史中的工具调用记录不完整，当前对话无法继续 | 新建对话；需要延续上下文时让 Agent 先总结旧对话 |
| `CONTEXT_TIER_LIMIT_EXCEEDED` | 当前内容超过上下文限制 | 减少附件、压缩内容或新建对话 |
| `MAX_TOKENS_TRUNCATED` | 回答已达到长度上限 | 减少内容，或新建对话继续 |

## 错误条：按「重试」处理（多为临时问题）

- 模型服务临时问题：
  - `PROVIDER_RATE_LIMITED` / `PROVIDER_OVERLOADED`（模型服务繁忙）
  - `PROVIDER_CALL_FAILED`
  - `PROVIDER_RESPONSE_INCOMPLETE`
  - `PROVIDER_KEY_UNAVAILABLE`（暂时没有可用的模型通道）
  - `PROVIDER_CONNECT_TIMEOUT` / `PROVIDER_READ_TIMEOUT`
  - `PROVIDER_CONNECTION_FAILED`
  - `PROVIDER_UPSTREAM_DISCONNECTED`
  - `UPSTREAM_DISCONNECT`
  - `MODEL_HUB_TIMEOUT` / `MODEL_HUB_UNAVAILABLE`
  - `MODEL_POLICY_UNAVAILABLE`
  - `ENTITLEMENT_UNAVAILABLE`（企业权限信息暂不可用）

  稍等片刻点「重试」。连续失败时检查网络和代理，或换一个模型。
- `UPSTREAM_TOOL_CALL_INVALID`：模型返回了无效的工具调用，这一轮没有生效，可以重试。
- `MCP_TIMEOUT` / `MCP_TOOL_CALL_FAILED`：连接器响应超时或调用失败。重试；反复失败就去「能力 › MCP」看这个连接器的日志（见 `troubleshooting-connect-extensions.md`）。
- `DESKTOP_TOKEN_EXPIRED`：登录凭据已过期，已尝试自动续期，重新发送本次请求即可。

## 错误条：只能关闭提示（需要用户或管理员处理）

| 错误码 | 界面说明 | 引导 |
|---|---|---|
| `DESKTOP_PRODUCT_DISABLED` | 企业尚未启用桌面端产品 | 联系企业管理员 |
| `AGENT_ACCESS_DENIED` | 当前账号没有使用 Agent 的权限 | 联系企业管理员 |
| `QUOTA_EXHAUSTED` | 企业额度已用尽 | 申请提额或稍后刷新额度 |
| `ENTERPRISE_CONTEXT_UNAVAILABLE` | 企业成员信息暂不可用 | 联系企业管理员 |
| `PROVIDER_AUTH_FAILED` | 模型服务配置异常 | 联系管理员 |
| `COMPANY_SCOPE_AUTH_REQUIRED` / `COMPANY_SCOPE_AUTH_FAILED` / `COMPANY_SCOPE_FORBIDDEN` | 企业模型服务配置不完整 / 认证失败 / 无权访问 | 联系管理员 |
| `MODEL_NOT_AVAILABLE` | 当前企业不可使用该模型 | 选择其他模型 |
| `DESKTOP_TOKEN_INVALID` / `DESKTOP_SESSION_REVOKED` | 登录凭据无效 / 登录会话已失效 | 重新登录 |
| `IDEMPOTENCY_*` | 请求标识过期、已被使用、仍在处理或无法安全重试 | 不要重复提交；等上一条处理完，再重新发起一次 |
| `CACHE_PREFIX_DRIFT` | 对话缓存状态已变化 | 重新发送本次请求 |
| `USAGE_ACCOUNTING_UNAVAILABLE` | 回答已完成，用量稍后在后台确认 | 无需处理，不影响继续对话 |

要先修改密码（`CREDENTIAL_PASSWORD_CHANGE_REQUIRED`）的处理见 `troubleshooting-startup-update.md`。

企业 Skill 相关报错，按错误条提示「同步 Skill 后重试」或「新建对话后重试」，权限问题联系企业管理员；不要尝试绕过。

## 本机产生的对话错误

| 错误码 | 界面说明 | 引导 |
|---|---|---|
| `THREAD_HYDRATION_FAILED` | 完整对话加载失败，本条消息未发出 | 稍后重新发送 |
| `THREAD_SAVE_FAILED` | 对话保存失败，但内容还在 | 无需操作，下次发送时自动补存；反复出现时检查磁盘空间 |
| `MODE_SWITCH_FAILED` | 模式切换未能生效，本条消息未发出 | 重新发送 |
| `THREAD_FORK_FAILED` | 分叉对话失败 | 稍后重试；这一轮还在生成或有进行中的 Complex 任务时不能分叉 |
| `TURN_INTERRUPTED_APP_EXIT` | 上一轮回复进行到一半应用就退出了 | 发一条消息让它接着做 |
| `TOOL_ARGUMENTS_EMPTY_LOOP` | 模型连续几次调用工具都给出空参数，这一轮已停止 | 重试，或换个模型 |
| `CACHE_BOUNDARY_PERSIST_FAILED` | 本机没能保存这一轮的缓存进度 | 直接重试，对话内容不受影响 |
| `AGENT_OP_FAILED` | 消息未能发出 | 稍后重试；持续出现就重启应用 |
| `SIDECAR_OP_FAILED` | 后台服务未就绪 | 稍后重试；见 `troubleshooting-startup-update.md` |
| `AGENT_THREAD_STREAM_ACTIVE` | 上一轮还在收尾 | 稍等再发 |
| `QUOTA_LEDGER_BUSY` | 本地数据库正忙，自动重试后仍未发出 | 稍后重发 |
| `SCOPE_STALE` | 账号状态已变化，本次操作已取消 | 重新发送 |
| `SCOPE_WRITE_FROZEN` | 正在切换账号 | 稍候再发送 |
| `MAINTENANCE_ACTIVE` | 正在进行数据恢复或维护 | 稍候再试 |

技能结果没通过服务器校验时，会自动去掉那一条再重试；仍失败或无法定位是哪一条时，这一轮结束，再发一条消息继续。

## 计划模式

- `PLAN_UNPARSEABLE`：规划模型的输出里解析不出任何步骤。系统已经自动重新请求过一次，仍失败才报这个码；用户可以直接重发，或把目标写得更具体。
- 计划模式的用法见 `modes-plan.md`。

## 子代理对话框（直接给子代理发消息时）

| 提示 | 原因 | 引导 |
|---|---|---|
| 子代理实例已回收（交付超过 2 小时或应用重启过），只能查看 | 实例已释放 | 只能查看记录；要继续就让主 Agent 重新派一个 |
| 已有另一个直接改工作区的子代理在运行 | 同时只能有一个直接改工作区的子代理 | 等它结束后再发 |
| 内容超过 8000 字符上限 | 单条太长 | 精简后再发 |
| 本对话后台子代理已满 | 后台子代理数量到上限 | 等其中一个结束再追问 |
| 子代理已经不在运行，这条补充没有送达 / 子代理还在运行，稍后再追问 | 运行状态不对 | 运行中只能补充，结束后才能追问 |
| 这个子代理不接受运行中补充 / 不支持直接对话 | 预设不支持 | 通过主 Agent 转达 |

子代理工作区相关报错（`sandbox_pool_full`、`shadow_too_large` 等）见 `troubleshooting-tools-sandbox.md`。

## 跨对话消息与协作对话

- `PEER_HOP_LIMIT`：往来轮数已达上限，已停止转发。
- `PEER_SUBAGENT_FORBIDDEN`：子代理不能发送跨对话消息。
- `PEER_RATE_LIMITED`：发送过于频繁，稍后再试。
- `THREAD_ID_AMBIGUOUS`：对话 id 不完整，匹配到多条，需要完整 id。
- `PEER_WORKSPACE_AMBIGUOUS` / `PEER_MODEL_AMBIGUOUS`：有多个同名项目或模型，需要指定 uuid 或模型 key。
- 新建对话被用户拒绝、确认超时，或处于无人值守模式时，都不会新建对话。
- 协作对话：一个主对话最多 12 个子对话；子对话不能再带子对话，主对话也不能设为子对话。提示「协作关系刚被修改」时，刷新后重试。
- 本对话记忆提示「超出本对话记忆上限」：先精简或删除其他条目。

## 语音输入

| 提示 | 引导 |
|---|---|
| 没有听到说话声 | 靠近麦克风再说一次 |
| 麦克风没有声音输入 | 开始录音 5 秒仍无声音输入时出现；检查设备是否被其他程序占用 |
| 麦克风打不开 | 检查设备和 Windows 的麦克风隐私权限 |
| 登录已失效 | 重新登录后再试 |
| 转写服务正忙 / 暂不可用 / 连不上 | 稍后再试；检查网络 |
| 这段录音太长了 | 分几段说 |

听写等识别结果最多 90 秒（`VOICE_ASR_TIMEOUT`），超时显示「连不上转写服务」，稍后再试即可。服务端错误码为 `VOICE_ASR_*` 一族。

## 图表与图片

- 图表数据不是有效 JSON、格式不对或字段不支持时，按原文显示，不渲染成图表。
- 含 HTML / 脚本、远程地址或函数时，出于安全考虑不渲染。
- 数据量过大时，改用表格或导出文件查看。
- 保存图片提示「不能保存到应用数据或安装目录」：换一个位置。
