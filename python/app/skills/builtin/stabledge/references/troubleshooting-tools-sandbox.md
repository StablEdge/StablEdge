# 排障：工具、文件与沙箱

这些错误多半出现在 Agent 自己的工具结果里。Agent 先按下表自行调整（改参数、换做法、缩小范围）；只有需要用户点按钮、授权或改设置时，才引导用户。

## 工具参数与重复失败

- `TOOL_ARGUMENTS_INVALID`：入参没通过工具校验。确定性错误，原样重试会被拦下。按报错改参数，或换一种做法。
- `TOOL_ARGUMENTS_EMPTY`：参数为空或缺必需字段，工具没执行。补齐参数。
- 同一轮内同一工具连续 3 次参数为空，这一轮会停止，用户看到 `TOOL_ARGUMENTS_EMPTY_LOOP`（见 `troubleshooting-chat-agent.md`）。

## 文件、终端与密钥

- `FS_FILE_TOO_LARGE`：整文件读取超上限（文本 16 MB，data URL 200 MB）。改为分段读取，或用外部程序打开。
- `TERMINAL_LOG_HIDDEN`：用户关闭了「Agent 读终端日志」，Agent 只能读自己的命令日志。
  - 请用户把输出粘贴过来，或到「设置 › 模型与 Agent › 安全」重新打开。
- `SHELL_TIMEOUT`：命令被宿主按超时终止，退出码未知，命令可能已部分执行。
  - 先检查产物和残留进程，再决定是否重跑。
  - 长任务改用持久会话加等待。
- 密钥环境变量（设置见 `settings-connect.md` 的「密钥环境变量」）：

| 错误码 | 含义 | 处理 |
|---|---|---|
| `SECRET_ENV_LOCAL_ONESHOT_ONLY` | 密钥只能注入一次性命令，持久会话不行 | 改用一次性执行 |
| `SECRET_ENV_REMOTE_HOST_NOT_GRANTED` | 第一次把密钥送到这台 SSH 主机 | 对话里会弹确认卡，用户允许后自动重试；拒绝、超时或无人值守时命令不执行 |
| `SECRET_ENV_REMOTE_NOT_ALLOWED` | 变量不在该主机白名单上（整条拒绝），或用了只注入本机的 `GH_TOKEN` / `GITLAB_TOKEN` | 请用户在「设置 › 连接与账号 › 密钥环境变量 › 远端主机」把变量加入白名单 |
| `SECRET_ENV_REMOTE_SHELL_UNSUPPORTED` | 识别不出远端 shell（只支持 POSIX sh 与 Windows PowerShell） | 换一台受支持的主机 |
| `SECRET_ENV_RESERVED_NAME` | 变量名会改变远端 shell 行为（如 `IFS`、`LD_PRELOAD`） | 换一个变量名 |
| `SECRET_ENV_GROUP_FULL` | 一个组最多 6 个变量 | 换组名，或请用户整理分组 |
| `SECRET_ENV_GROUP_NOT_FOUND` | 组不存在，整条命令未执行 | 先列出现有组（组名不区分大小写） |
| `SECRET_ENV_GROUP_NAME_INVALID` / `SECRET_ENV_GROUP_NAME_TAKEN` | 组名为空、含控制字符、超过 64 个字符，或与现有组重名 | 换一个名字 |

## Skill 脚本与沙箱

Skill 脚本在 Windows 沙箱里运行，只能在本地项目里运行。Linux 见 `references/troubleshooting-linux.md`。

| 错误码 | 含义 | 处理 |
|---|---|---|
| `SKILL_SCRIPT_BASH_RUNTIME_NOT_FOUND` | 运行 `.sh` 脚本时找不到 Git Bash | 请用户安装 Git for Windows |
| `SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED` | 脚本声明要联网，但 Skill 脚本沙箱联网组件没装 | 请用户到「设置 › 高级与诊断 › Skill 脚本沙箱联网」点「启用」（要管理员授权，用户本人操作） |
| `SKILL_SCRIPT_SANDBOX_NETWORK_HELPER_OUTDATED` | 联网组件是旧版本 | 同一页点「修复」 |
| `SKILL_SCRIPT_SANDBOX_PREPARING` / `SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING` | 首次在这个项目里运行，沙箱授权还在后台准备（或接着上次中断继续），等了 15 秒没铺完；脚本没启动 | 稍后重试 |
| `SKILL_SCRIPT_SANDBOX_NETWORK_BUSY` | 同一项目里正有联网方式不同的脚本在跑；脚本没启动 | 等那个脚本结束再试 |
| `SKILL_SCRIPT_TIMEOUT` | 脚本运行超时，已被终止 | 缩小处理范围，或调大超时 |
| `SKILL_SCRIPT_WORKSPACE_UNAVAILABLE` | 对话没绑定本地项目（SSH 项目、没设全局项目目录的全局对话等） | 在本地项目里的对话中运行 |
| `SKILL_SCRIPT_WORKSPACE_PROTECTED` | 项目目录是受保护目录或在其中 | 换一个普通项目目录 |
| `SKILL_SCRIPT_BUILTIN_GRANT_REQUIRED` | 内置 Skill 的脚本授权不可用（从没授权过，或闲置超过 30 分钟） | 重新加载该 Skill 再运行 |
| `SKILL_SCRIPT_SNAPSHOT_TOO_LARGE` | Skill 目录超过运行快照上限（50000 个文件 / 单文件 128 MiB / 合计 1 GiB） | 精简 Skill 目录 |
| `SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT` | 快照准备超过 25 秒；后台仍在构建 | 稍后重试，通常会命中缓存 |
| `SKILL_SCRIPT_SANDBOX_UNAVAILABLE` | 系统沙箱当前不可用 | 重启应用后重试；仍不行就打包日志 |
| `SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE` | 启动前的保护核验没通过，脚本没启动 | 重试；反复出现就打包日志 |
| `SKILL_SCRIPT_SANDBOX_RESTORE_FAILED` | 脚本已运行，但结束后受保护目录的权限没能恢复原样 | 视为脚本可能已执行；重启应用（下次启动会自动恢复），打包日志 |

- 没有声明要联网的脚本遇到联网组件没装或是旧版时，不报错，而是断网继续跑，stderr 第一行以 `[stabledge] SANDBOX_NETWORK_OFFLINE` 开头。脚本因此连不上网时，按上表引导用户启用或修复。
- `UNATTENDED_HARD_EXCEPTION_BLOCKED`：无人值守运行（任务中心节点、试运行、定时）遇到必须由用户当场确认的调用，直接拒绝，运行记为「需要你处理」。这类步骤要在有人值守的对话里做。

## 子代理工作区

设置见 `settings-agent.md` 的「子代理工作区」，模式说明见 `modes-subagents.md`。

- `sandbox_pool_full`：沙箱池已满，派发会自动排队；续聊重新取槽失败时才报给主 Agent。等其他子代理结束。
- `shadow_too_large`：给非 git 项目拍快照时，一次新发现的文件超过 10 万个（多半是排除规则漏了大目录），什么都没建；超过字节数上限也报这个码。
  - 引导用户在「影子仓库排除规则」里补规则后重试；报错里会列出文件最多的前 5 个目录。
- `sandbox_repo_scope`：按仓库定位的沙箱里，子代理用文件工具写所选仓库以外的文件，被拒绝（读不受限）。
- `subagent_build_forbidden`：可写子代理（operator / builder）不能跑构建、编译、打包或安装依赖的命令。由主 Agent 合并后统一构建。
- `SANDBOX_POLICY_INVALID`：设置页的回收设置不合法（闲置回收天数要在 1～365，单项目磁盘上限要在 1～1024 GB，留空表示不限）。

## Office 文件

| 错误码 | 含义 | 处理 |
|---|---|---|
| `OFFICE_WORKER_UNAVAILABLE` | Office 处理组件暂时不可用 | 未保存修改保留，稍后再存；持续出现就重启应用 |
| `OFFICE_IO_FAILED` | 读写原文件失败（被其他程序占用、无写权限、磁盘满） | 关闭占用该文件的 Word / Excel 等程序后重试 |
| `OFFICE_PATH_DENIED` | 文件不在工作区和允许范围内 | 把文件放进当前项目或允许范围内再打开 |
| `OFFICE_DOC_PROTECTED` | 文档开了 Word 的「限制编辑」 | 不要尝试解除保护；请用户在编辑器里点「复制一份来改」，改副本 |
| `OFFICE_OP_REQUIRES_APPROVAL` | 全部接受 / 全部拒绝修订、删除批注要用户逐次批准 | 单独发起这一步，等用户在卡片上批准；被拒就不再绕过 |
| `OFFICE_XLSX_BASE_CHANGED` | 打开后表格被 Agent 或别的程序改过 | 重新打开再改 |
| `OFFICE_XLSX_ZIP_CORRUPT` | xlsx 文件已损坏 | 不要重试；请用户用备份或历史版本恢复 |
| `OFFICE_XLSX_TOO_LARGE` | 表格大到无法在应用内打开 | 用外部程序打开 |
| `OFFICE_PRE_WRITE_BASELINE_FAILED` | 写入前没能保存原版本（磁盘满等），为不丢原内容本次没写入 | 腾出磁盘空间后重试 |
| `OFFICE_REVISION_MISMATCH` | 修订与当前文档对不上 | 重新检查文档后再操作 |
| `OFFICE_TARGET_NOT_FOUND` / `OFFICE_OP_INVALID` / `OFFICE_SHEET_NOT_FOUND` / `OFFICE_CELL_REF_INVALID` / `OFFICE_SHEET_NAME_INVALID` | 定位或参数不对，整批不落盘 | 重新检查文档拿到正确的 id 或地址，再提交 |

工作表名最长 31 字符，不能含 `\ / ? * [ ] :`；只剩一张表时不能删除（`OFFICE_SHEET_DELETE_LAST`）。

## 知识库与云盘

| 错误码 | 处理 |
|---|---|
| `KNOWLEDGE_NOT_FOUND` | 目标不存在或无权访问，核对 id |
| `KNOWLEDGE_FORBIDDEN` | 没有该操作权限或目标在只读区域 |
| `KNOWLEDGE_REAL_NAME_REQUIRED` | 请用户先完成实名认证 |
| `KNOWLEDGE_POLICY_DENIED` | 企业策略不允许 |
| `KNOWLEDGE_NAME_CONFLICT` | 同一目录下已有同名对象，换个名字 |
| `KNOWLEDGE_QUOTA_EXCEEDED` | 存储容量不足 |
| `KNOWLEDGE_AUTH_REQUIRED` | 请用户重新登录 |
| `KNOWLEDGE_PASSWORD_CHANGE_REQUIRED` | 请用户先修改密码（见 `troubleshooting-startup-update.md`） |
| `KNOWLEDGE_READ_REQUIRED` | 更新前要在本对话里完整读过该文档全文，先读全文 |
| `KNOWLEDGE_STALE_VERSION` | 读取后文档已被改，重新读取后合并 |
| `KNOWLEDGE_HEADING_RESERVED` | 正文不能含 `#` / `##` 标题（保留给知识库名和文档名），从 `###` 开始 |
| `KNOWLEDGE_APPROVAL_REQUIRED` | 更新、改名要用户逐次确认 |
| `KNOWLEDGE_DRIVE_TOO_LARGE` | 云盘文件超过 4 MiB，不能读进对话，改用 `drive_download` 下载到工作区 |
| `KNOWLEDGE_DRIVE_UPLOAD_TOO_LARGE` | 超过云盘单文件上限 5 GiB |
| `KNOWLEDGE_DRIVE_REDIRECT_DENIED` | 云盘的下载跳转地址不在白名单里，或不是 https，宿主拒绝下载；重试没用，把说明里的宿主错误码告诉用户，由管理员核对下载域名 |
| `KNOWLEDGE_DRIVE_DOWNLOAD_TOO_LARGE` | 超过单次下载上限 200 MiB，不要重试 |
| `KNOWLEDGE_UNAVAILABLE` | 服务暂不可用，稍后重试 |

## 浏览器

| 错误码 | 含义 | 处理 |
|---|---|---|
| `BROWSER_USER_TAB_MISSING` | 读不到用户的网页标签，说明里写明是哪种情况 | 照说明转告用户：没有网页标签就在编辑区标签栏点「+」（新建网页）或首页「空白网页标签」打开；标签已休眠就点一下那个标签；在岛形态就双击岛小球回工作区。也可改用 Agent 自己的浏览器（target=agent） |
| `BROWSER_USER_TAB_READONLY_SURFACE` | 当前是岛形态，用户页面只读 | 读页面不受影响；要操作就请用户回到主窗口 |
| `BROWSER_USER_TAB_LOGIN_DENIED` | 保管箱凭据只填进 Agent 自己的浏览器 | 在 Agent 浏览器里登录 |
| `BROWSER_USER_TAB_EXTERNAL_DENIED` | 外部任务会话不能碰用户标签 | 只用 Agent 浏览器 |
| `BROWSER_USER_TAB_HIDDEN` | 用户标签隐藏时截图失败 | 改用读文本，或等用户切回该标签 |
| `BROWSER_USER_ACTION_TIMEOUT` | 单次操作超过 15 秒 | 重试 |
| `USER_TOOK_OVER` | 用户在页面里亲手点击或按键，已接手 | 本轮停下，询问用户 |
| `PAGE_CHANGED` | 页面地址和上次已知的不一致 | 重新读一遍页面再操作 |
| `BROWSER_FILE_URL_REJECTED` | `file://` 地址不合规（网络共享、设备路径等） | 改用项目内的本机文件路径 |

## 定时

设置的定时在「自动化节点 › 全部定时」查看，见 `capabilities-modules.md`。

| 错误码 | 含义 |
|---|---|
| `SCHEDULE_RULE_INVALID` | 时间规则不合法（时刻不是 HH:MM、星期或日期不存在、时区名不对等） |
| `SCHEDULE_IN_PAST` | 单次任务的时刻不晚于现在 |
| `SCHEDULE_TOO_FAR` | 单次任务晚于 15 年后 |
| `SCHEDULE_INTERVAL_TOO_SHORT` | 重复间隔小于 1 分钟 |
| `SCHEDULE_LIMIT_THREAD` / `SCHEDULE_LIMIT_USER` | 本对话已有 10 个 / 本账号已有 50 个活跃定时，先删掉不用的 |
| `SCHEDULE_DECLINED` | 用户在确认卡上拒绝了 |
| `SCHEDULE_UNATTENDED_FORBIDDEN` | 无人值守轮（含定时任务自己发起的轮）里不能再建定时 |
| `SCHEDULE_ARGUMENT_INVALID` | 标题为空或超过 40 字，提示词为空或超过 2000 字 |

## 规则文件（AGENTS.md）

设置见 `settings-memory.md` 的「项目规则」。

- `RULE_PROPOSAL_STALE`：规则提议已过期（7 分钟），或目标文件在这期间被改了。重新提议。
- `RULE_PROPOSAL_SCOPE_INVALID`：目标不是 `AGENTS.md` / `AGENTS.override.md`、在受保护目录、父目录不存在，或内容超过 32 KiB。
- `RULE_PROPOSAL_BYPASS_DENIED`：规则文件不能用普通写文件的方式改，只能走规则提议。
- `PROJECT_RULES_CONFLICT`：保存时文件已被别处改过，重新打开再改。
- `PROJECT_RULES_READONLY`：只能编辑规范拼写的 `AGENTS.md` / `AGENTS.override.md`，旧名只能查看。
- `PROJECT_RULES_INVALID`：路径不规范或文件超过 32 KiB 等。
- `PROJECT_RULES_UNAVAILABLE`：本机数据库读不了，或远端 SSH 不可用。

## 预览、打开方式与转写

- `HTML_PREVIEW_UNAVAILABLE`：预览服务还没就绪，会自动重试一次，仍失败显示静态预览。
- `HTML_PREVIEW_PATH_DENIED`：文件在受保护目录或直接放在盘符根下，只能静态预览。
- `FS_OPEN_EXECUTABLE_BLOCKED`：可执行文件和脚本不能直接用系统程序打开，可以在资源管理器中查看。
- `CLOUD_OPEN_TOO_LARGE`：云盘文件超过 200 MB，不能下载后打开，请到云盘网页下载。
- 音视频转写（`MEDIA_TRANSCRIBE_*`）：
  - `TOO_LONG`：单次最长 4 小时，超过就分段。
  - `NO_AUDIO`：文件没有音轨。
  - `NO_SPEECH`：几乎没有声音或没识别出文字。
  - `FFMPEG_MISSING`：随包的 ffmpeg 不在，安装不完整，请重新安装。
  - `DISABLED`：语音识别未开通，或需要企业身份。

## Git 操作（文件栏、状态栏的 Git 按钮）

| 错误码 | 处理 |
|---|---|
| `GIT_OPS_AUTH_FAILED` | 远端认证失败，检查 SSH 密钥或凭据管理器 |
| `GIT_OPS_HOST_KEY_UNKNOWN` | SSH 主机指纹未确认，请用户先在终端里连接一次该主机 |
| `GIT_OPS_HOOK_COMMAND_MISSING` | Git 钩子需要的命令（如 node、python）不在 PATH 中，是环境问题 |
| `GIT_OPS_HOOK_FAILED` | 提交被 Git 钩子拒绝，看钩子输出 |
| `GIT_OPS_PROTECTED_BRANCH` | 分支受保护，推送到新分支后发起合并请求 |
| `GIT_OPS_PULL_NOT_FF` / `GIT_OPS_BEHIND_UPSTREAM` / `GIT_OPS_PUSH_REJECTED` | 本地和远端都有新提交，先拉取再推送 |
| `GIT_OPS_PULL_BLOCKED` / `GIT_OPS_SWITCH_BLOCKED` / `GIT_OPS_DIRTY_TREE` | 有未提交改动挡着，先提交或暂存 |
| `GIT_OPS_WORKSPACE_ACTIVE` | 有对话或子代理正在这个目录里运行，等它结束 |
| `GIT_OPS_IDENTITY_MISSING` | 缺少提交身份，填写姓名和邮箱 |
| `GIT_OPS_BRANCH_IN_USE` | 这个分支已在另一个工作树里检出 |
| `GIT_OPS_OPERATION_IN_PROGRESS` | 仓库里有合并等操作正在进行，先完成或中止 |
| `GIT_OPS_EXISTING_REPO_UNREADABLE` | 目录里已有读不了的 Git 数据，为保护历史没有初始化 |
| `GIT_OPS_INVALID_URL` | 远端地址无效，或地址里带了密码 |
| `GIT_OPS_GIT_NOT_FOUND` | 没有找到可用的 Git，请用户安装 |
| `GIT_OPS_BUSY` / `GIT_OPS_NETWORK` / `GIT_OPS_TIMEOUT` | 稍后重试 |

代码托管账号相关的 `FORGE_*` 与 CI 的 `CICD_*` 见 `troubleshooting-connect-extensions.md`。
