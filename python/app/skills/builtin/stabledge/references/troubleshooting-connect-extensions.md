# 排障：连接与扩展

远端控制、手机、MCP、Skill 安装、插件窗口、代码托管与 CI、派任务进来与任务同步。对应设置见 `settings-connect.md`，能力中心见 `capabilities-modules.md`。

通用自查：

- 先看渠道卡片或连接器详情上的状态和错误码。
- 左侧导航「远端控制」页的「复制诊断信息」可以拿到连接器状态与账号概况，不含凭据和会话内容。
- 凭据只存在系统钥匙串，界面读不回明文。凭据有问题时，请用户重新填写，不要让用户把令牌贴进对话。

## 远端控制：通用

| 错误码 / 提示 | 原因 | 引导用户 |
|---|---|---|
| `CHANNEL_PROVIDER_AUTH_FAILED`（令牌无效或已被吊销） | 平台拒绝凭据 | 在账号卡片「更新凭据」重新填写，再重启连接器；连接器只会低频重试 |
| `CHANNEL_PROVIDER_NETWORK_UNREACHABLE`（网络不可达，请检查代理） | DNS / TLS / 代理握手失败或超时 | 检查网络与代理地址；会自动退避重连 |
| `CHANNEL_PROVIDER_TRANSPORT_FAILED` | 连接器本地故障 | 自动重试；持续出现就重启 StablEdge |
| `CHANNEL_PROXY_URL_INVALID` | 代理地址只支持 http / https / socks5，且不能带账号密码 | 改代理地址；代理不可用时该账号被跳过，不会悄悄改成直连 |
| `CHANNEL_SECRET_INVALID` / 凭据格式不正确 | 凭据形状不对 | 按向导说明重新填写 |
| `CHANNEL_ACCOUNT_CREDENTIAL_MISSING` | 账号已启用但钥匙串里没有凭据 | 卡片标「要处理」，点「更新凭据」（扫码渠道为「重新扫码」） |
| `CHANNEL_ACCOUNT_NEEDS_REAUTH` | 凭据录过，但当前读不到 | 同上，重新录入或重新扫码 |
| `CHANNEL_ACCOUNT_START_FAILED` | 凭据齐全但连接器进程没能启动 | 卡片标「连不上」，在状态条点「立即重试」 |
| `CHANNEL_CONNECTOR_START_FAILED` / `CHANNEL_CONNECTOR_UNAVAILABLE` | 连接器启动失败或没有就绪 | 稍后重试；一直这样就重启 StablEdge |
| `CHANNEL_CONNECTOR_NOT_ENABLED` | 远端控制还没启用 | 先打开「启用接入」 |
| `CHANNEL_MODEL_REQUIRED` | 账号还没选对话模型 | 每个账号都要选一个模型才能回复 |
| `CHANNEL_ACCOUNT_EXISTS` | 这个账号已经接入过 | 在远端控制里找到它直接修改 |
| `CHANNEL_REPLY_WINDOW_EXPIRED` | 平台只允许在对方消息后一段时间内被动回复（QQ 单聊 60 分钟、群 / 频道 5 分钟） | 等对方再发一条 |
| `CHANNEL_REPLY_QUOTA_EXHAUSTED` | 同一条消息能被动回复的次数用完（QQ 单聊 4 次、群 5 次） | 等对方再发一条 |
| `CHANNEL_PROVIDER_SESSION_EXPIRED` | 这个会话的回复凭据已过期 | 等对方再发一条消息 |
| `CHANNEL_PROVIDER_RATE_LIMITED` | 发送过于频繁，被平台限流 | 稍后自动重试 |
| `CHANNEL_ATTACHMENT_UNSUPPORTED` | 该渠道或会话类型不支持这种附件 | 改发文字或链接 |

远端对话里 Agent 能做什么，取决于账号的「远端权限」档。远端没人能替用户点确认，要执行命令就得是「完全操作」。见 `settings-connect.md`。

## 远端控制：各渠道

- Slack：
  - `CHANNEL_PROVIDER_SCOPE_MISSING`：应用缺权限，常见于令牌缺 `connections:write`，或 bot 缺 `chat:write` / `files:write`。在 Slack 后台补齐后重新安装到工作区。
  - `CHANNEL_PROVIDER_NOT_IN_CHANNEL`：先把机器人邀请进频道。
  - 附件上限 30 MB。
- Discord：
  - `CHANNEL_PROVIDER_INTENT_MISSING`：开发者后台没开 Message Content Intent。连接器还在线，但读不到消息正文；开启后重启连接器。
  - 附件上限 10 MiB。
- QQ：
  - `CHANNEL_PROVIDER_QQ_AUTH`：核对 AppID 与 AppSecret，或在开放平台重置 AppSecret 后重新填写。
  - `CHANNEL_PROVIDER_QQ_MEDIA_TOO_LARGE`：附件超过 5 MB。
- 企业微信：
  - `CHANNEL_PROVIDER_WECOM_SUPERSEDED`：同一个机器人在别处建立了新连接，本机被顶下线，而且不会自动重连（否则两边轮流掉线）。先停掉另一处的连接，再点「立即重试」。
  - `CHANNEL_PROVIDER_WECOM_RATE_LIMITED`：每个会话回复加推送合计每分钟 30 条。
  - `CHANNEL_PROVIDER_WECOM_UPLOAD_FAILED`：附件超过 50 MB，或上传被拒。
  - `CHANNEL_PROVIDER_AUTH_FAILED`：Bot ID / Secret 错，或机器人没开 API 长连接。
- 飞书：
  - `CHANNEL_PROVIDER_LARK_AUTH_FAILED`：核对 App ID 与 App Secret。
  - `CHANNEL_PROVIDER_LARK_CONNECT_FAILED`：确认应用已发布并开启「使用长连接接收事件」，再检查网络或代理。会按 5 秒 / 30 秒 / 120 秒退避重启，最多 3 次。
  - `CHANNEL_PROVIDER_LARK_SDK_MISSING`：连接器缺少飞书组件，需要重新安装或升级 StablEdge。
  - `CHANNEL_PROVIDER_LARK_BACKFILL_SCOPE_MISSING`：群消息补拉需要 `im:message.group_msg` 权限，在开放平台补权限并发布版本。
  - `CHANNEL_PROVIDER_LARK_BACKFILL_BOT_NOT_IN_CHAT`（飞书码 230002）：机器人不在这个群里，先把机器人拉进群，重试没用。
  - `CHANNEL_PROVIDER_LARK_BACKFILL_SECRET_CHAT`：保密群不允许读历史，只能靠实时推送。
  - 发送文件还需要在开放平台补勾 `im:resource` 权限。
- 钉钉：`CHANNEL_PROVIDER_DINGTALK_AUTH`：核对 Client ID 与 Client Secret 后重新填写。
- 微信：
  - 登录失效时点卡片上的「重新扫码」。
  - 扫码会话过期就返回上一步重新扫。
  - `CHANNEL_REAUTH_IDENTITY_CHANGED`（旧版本报 `CHANNEL_WECHAT_REAUTH_IDENTITY_CHANGED`）：这次扫码的微信号和原来不是同一个，选择「替换这张卡片」还是新增一张。
  - 微信只能一对一，而且要对方先发过消息才能回。

## 手机（SER）

| 状态 / 错误码 | 含义 | 引导 |
|---|---|---|
| 中转「暂时连不上，稍后自动重试」（`MOBILE_RELAY_UNREACHABLE`） | 控制连接暂时连不上中转 | 等待自动重连，检查网络 |
| 「中转已作废本机登记，下次启用时重新注册」（`MOBILE_RELAY_REVOKED`） | 中转作废了本机登记，已停止重连 | 关闭再打开手机连接，会重新注册 |
| `MOBILE_RELAY_REPLACED` | 另一个进程用同一登记连上了中转，本机停止重连 | 确认没有第二个 StablEdge 在运行，再重新打开手机连接 |
| `MOBILE_RELAY_BAD_SIGNATURE` | 校时后仍连续签名校验失败，本机中转凭据可能失配，已停止重连 | 关闭再打开手机连接；仍不行就复制诊断信息给技术支持 |
| 「已停止，请检查中转地址或稍后重新打开手机连接」 | 中转出错停止 | 稍后重新打开手机连接 |
| `MOBILE_RELAY_PUSH_GONE` | 这台手机的推送句柄已失效 | 在手机上打开 SER 重新连接，让它重新上报 |

手机没连着时用系统通知提醒，需要导入 APNs 推送密钥（见 `settings-connect.md`）。

## MCP 连接器

在「能力 › MCP」的连接器详情里看「日志」标签。

| 错误码 | 含义 | 引导 |
|---|---|---|
| `LOCAL_MCP_UNTRUSTED` | 启动配置未经信任，或指纹变了（可执行文件被替换、参数改动） | 核对后重新确认信任 |
| `LOCAL_MCP_SERVER_FAULTED` | 连续失败已进入故障态 | 用户手动重启这个连接器 |
| `LOCAL_MCP_CONFIG_INVALID` | 命令为空、变量解析不了、缺必填密钥、工作目录不存在等 | 修改配置 |
| `LOCAL_MCP_START_FAILED` / `LOCAL_MCP_START_TIMEOUT` | 进程拉不起来，或握手失败、超时 | 检查命令与参数，看连接器「日志」里的报错 |
| `LOCAL_MCP_SERVER_EXITED` | 调用中进程退出，会退避后重连 | 看日志 |
| `LOCAL_MCP_URL_BLOCKED` | 远程地址或重定向目标被拒（比如私网未放行） | 确认地址可信后，在连接器配置里开启私网访问 |
| `LOCAL_MCP_AUTH_REQUIRED` | 远程服务器回 401：缺少或配错鉴权请求头 / Bearer 令牌 | 在「密钥」页填写完整（例如 `Authorization` 写成 `Bearer <令牌>`） |
| `LOCAL_MCP_AUTH_FAILED` | 远程服务器回 403：凭据有效但权限不足 | 换权限足够的凭据 |
| `LOCAL_MCP_CLIENT_CERT_UNREADABLE` / `LOCAL_MCP_CLIENT_CERT_INVALID` | 客户端证书读不到，或不是未加密 PEM、证书与私钥不配对、保存后文件被改 | 在「密钥」页重新选择未加密 PEM 证书与私钥 |
| `LOCAL_MCP_TOOL_TIMEOUT` | 单次调用超时（总时长上限 600 秒） | 缩小请求，或稍后重试 |
| `LOCAL_MCP_RESULT_TOO_LARGE` | 结果超过 16 MiB | 缩小请求范围 |
| `LOCAL_MCP_CAPACITY` | 同时运行的连接器已满 | 停用不用的连接器 |
| `LOCAL_MCP_DISABLED` / `LOCAL_MCP_POLICY_BLOCKED` | 被用户停用，或被企业策略禁用 | 启用它；企业策略问题联系管理员 |
| `LOCAL_MCP_APPROVAL_DENIED` / `LOCAL_MCP_APPROVAL_REQUIRED` | 用户拒绝，或需要审批（无人值守时不在白名单就直接拒） | 有人值守时重新发起；审批规则在「MCP 审批规则」里管理 |
| `LOCAL_MCP_TRANSPORT_UNSUPPORTED` | 不支持的传输方式（如 websocket） | 换用受支持的方式 |

Agent 帮忙安装 MCP 时：

- `LOCAL_MCP_INSTALL_SECRET_PLAINTEXT`：配置里不能写明文密钥，要改成引用。
- `LOCAL_MCP_INSTALL_FIELD_FORBIDDEN`：带 `cwd` / `envFile` 的配置要用户在「能力中心 › MCP」手工配置。
- `LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED`：外部任务会话不能装 MCP，要在本机对话里装。
- `LOCAL_MCP_INSTALL_TOKEN_EXPIRED`：预览已超过 10 分钟或已用过，重新预览。

## Skill 安装与合集

| 错误码 | 引导 |
|---|---|
| `SKILL_INSTALL_HTTPS_REQUIRED` | 远程来源必须是 HTTPS |
| `SKILL_INSTALL_MANIFEST_MISSING` / `SKILL_INSTALL_MANIFEST_AMBIGUOUS` | 没有 `SKILL.md`，或同一目录里有多个 |
| `SKILL_INSTALL_TOKEN_INVALID` / `SKILL_INSTALL_SOURCE_CHANGED` | 预览过期、已用过，或预览后来源变了，重新预览 |
| `SKILL_INSTALL_COMPRESSION_RATIO_TOO_HIGH` | 压缩比超过 200:1（疑似压缩炸弹），不予安装 |
| `SKILL_INSTALL_ARCHIVE_TOO_LARGE` / `SKILL_INSTALL_TOO_MANY_FILES` / `SKILL_INSTALL_FILE_TOO_LARGE` / `SKILL_INSTALL_EXPANDED_TOO_LARGE` | 安装包超限，精简后再装 |
| `SKILL_INSTALL_UNSAFE_PATH` | 安装包里有不安全的路径 |
| `SKILL_INSTALL_VALIDATION_FAILED` | Skill 校验没通过，按提示修 `SKILL.md` |
| `SKILL_INSTALL_BATCH_ROLLED_BACK` | 批量安装失败，已整体恢复到安装前，可以重试 |
| `SKILL_INSTALL_APPROVAL_EXPIRED` / `SKILL_INSTALL_APPROVAL_DENIED` | 审批超过 10 分钟或被拒，重新发起 |
| `SKILL_BUNDLE_ENTERPRISE_PUBLISHED` | 合集里有成员已发布到部门或企业，回到单个卸载逐个选择处理方式 |
| `SKILL_PLUGIN_DISABLED` | 插件带的 Skill 因所属插件未启用被跳过，启用该插件即可 |

Skill 列表里标「解析失败」的，是 `SKILL.md` 有问题，本轮没加载，修复后会自动恢复。

## 插件窗口

- `PLUGIN_WINDOW_PERMISSION_DENIED`：插件缺少窗口权限，或可选权限（置顶、透明等）没被授予。在能力页的插件详情里授予；标「需重新确认」时点权限名重新授予。
- `PLUGIN_WINDOW_LIMIT_REACHED`：窗口已打开（单实例），或插件窗口数到上限。关掉已有窗口再试。
- `PLUGIN_WINDOW_SIGNED_OUT`：未登录时不能打开插件窗口，先登录。
- `PLUGIN_WINDOW_WEB_ANY_DISABLED`：「允许插件窗口打开任意网页」是关的（默认关闭），见 `settings-system-advanced.md`。白名单网页不受影响。
- `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`：打开或聚焦窗口必须由用户点击触发。
- `PLUGIN_WINDOW_OPEN_FAILED`：系统没能创建窗口，稍后重试。

## 代码托管账号（`FORGE_*`）

| 错误码 | 引导 |
|---|---|
| `FORGE_ACCOUNT_REQUIRED` | 先在「设置 › 连接与账号 › 代码托管账号」连接这个平台的账号 |
| `FORGE_TOKEN_INVALID` / `FORGE_REAUTH_REQUIRED` | 令牌无效或登录已失效，重新连接 |
| `FORGE_SCOPE_MISSING` | 令牌权限不足，换一个权限足够的令牌 |
| `FORGE_GH_NOT_INSTALLED` / `FORGE_GLAB_NOT_INSTALLED` | 没找到 gh / glab，换一种登录办法或粘贴个人令牌 |
| `FORGE_GH_NOT_LOGGED_IN` / `FORGE_GLAB_NOT_LOGGED_IN` | 先运行 `gh auth login` / `glab auth login`，自建服务器要加 `--hostname` |
| `FORGE_GH_TOKEN_EXPIRING` / `FORGE_GLAB_TOKEN_EXPIRING` | CLI 的令牌会被它定期更换，导入后很快失效，换一种登录办法或粘贴个人令牌 |
| `FORGE_OAUTH_EXPIRED` / `FORGE_OAUTH_FLOW_NOT_FOUND` | 设备码过期或这次登录已结束，重新开始登录 |
| `FORGE_OAUTH_DENIED` | 已在 GitHub 上取消授权 |
| `FORGE_INSECURE_HOST` | `http://` 主机要先确认允许不安全连接 |
| `FORGE_RATE_LIMITED` / `FORGE_NETWORK` | 平台限流或网络问题，稍后重试 |

## CI/CD

- `CICD_NOT_AVAILABLE`：当前项目没有可用的 CI/CD（没有可识别的远端，或平台不提供 CI 接口）。
- `CICD_ACCOUNT_CHOICE_REQUIRED`：这个主机有多个账号，先为项目选一个。
- `CICD_READ_ONLY`：令牌只有只读权限，只能查看。
- `CICD_NOT_DISPATCHABLE`：该任务没有声明手动触发。
- `CICD_PRECHECK_FAILED`：运行前检查未通过，先处理提示项。
- `CICD_THREAD_NOT_LOCAL` / `CICD_NOT_A_REPO`：CI/CD 对话只能建在本地 Git 项目下。

## 派任务进来与任务同步

派任务进来：

| 错误码 | 引导 |
|---|---|
| `ISSUE_INTAKE_CREDENTIAL_MISSING` | GitHub 来源用「代码托管账号」里的 github.com 账号；飞书用「远端控制」里的飞书账号 |
| `ISSUE_INTAKE_FORGE_ACCOUNT_MISSING` | 选不到可用的 github.com 账号，接单回执与完成回写会发不出去，先连接账号 |
| `ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED` | 8 秒内没确认账号可用（网络或平台出错），稍后再检查 |
| `ISSUE_INTAKE_TEAM_ONLY` | 团队指派、同事转发等来源只在团队版提供 |
| `ISSUE_INTAKE_FEISHU_NOT_MIGRATED` | 还没选「远端控制」里的飞书账号，去选或新建 |
| `ISSUE_INTAKE_CHANNEL_NOT_CONNECTED` | 远端控制的连接器没在运行，回复会延后 |
| `ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED` | 勾选的任务群不在远端控制的放行名单里，先放行 |
| `ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT` | 机器人不在这个群里，把它拉进群后重试 |
| `ISSUE_INTAKE_BACKFILL_SCOPE_MISSING` | 没授予 `im:message.group_msg`，关机期间的 @ 不会补回 |
| `ISSUE_INTAKE_RATE_LIMITED` | Agent 在 10 分钟内已新建 5 条待办，等窗口过去 |

任务同步：

- `ISSUE_SYNC_NOT_CONNECTED`：该平台还没在「设置 › 连接与账号 › 任务同步」里连接。
- `ISSUE_SYNC_AUTH_FAILED`：凭据无效或已过期。
- `ISSUE_SYNC_PERMISSION_MISSING`：缺权限，详情里列出缺少的权限名。
- `ISSUE_SYNC_ROUTE_INVALID`：「同步到」不合法（超过一个平台、平台没连接或没启用、目标不是当前绑定的仓库 / 空间）。
- `ISSUE_SYNC_CONFLICT`：外部版本已变，本地优先覆盖，并在「等我处理」里出一条冲突提示。
- `ISSUE_SYNC_READ_ONLY`：这条任务是只读镜像，只能查看。

## 对话安全档与访问范围

- `THREAD_SAFETY_GLOBAL_WRITE_FAILED`：改全局「默认需要安全确认」失败（超过 5 秒），开关已回滚，重试。
- `THREAD_SAFETY_STORAGE_FAILED` / `THREAD_ACCESS_SCOPE_STORAGE_FAILED`：本机数据库读写失败，状态没变，稍后重试。读不出来期间按受限处理，不会放宽。
- `THREAD_SAFETY_NOT_FOUND` / `THREAD_ACCESS_SCOPE_NOT_FOUND`：对话已被删除。
