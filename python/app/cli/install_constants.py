"""Agent 安装本地 CLI（W4b cli_install）的常量：工具名、动作、来源、网关路由、超时与缓存上限。

安装脚本开关、风险码、命令模板只在宿主 ``src-tauri/src/cli/install/constants.rs`` 定义，这里不留副本：
sidecar 只原样转述宿主给的 ``command`` / ``args`` / ``risk``。
"""

from __future__ import annotations

CLI_INSTALL_TOOL_NAME = "cli_install"
ACTION_PREVIEW = "preview"
ACTION_COMMIT = "commit"

#: 来源与 npm 方式（与宿主 ``dto.rs`` 的 ``InstallSource`` / ``NpmMode`` 同值）。
SOURCE_WINGET = "winget"
SOURCE_NPM = "npm"
SOURCE_PIP = "pip"
NPM_MODE_GLOBAL = "global"
NPM_MODE_NPX = "npx"

# ---- 安全网关路由（sidecar → 宿主，只接受 sidecar 网关令牌；宿主 routes/cli.rs） ----
ROUTE_CLI_INSTALL_PREVIEW = "/secure/cli/install/preview"
ROUTE_CLI_INSTALL_COMMIT = "/secure/cli/install/commit"
#: Q359：弹卡前登记宿主审批票据（宿主 ``routes/cli_install_approval.rs``）。
ROUTE_CLI_INSTALL_APPROVAL = "/secure/cli/install/approval"

#: preview 只校验、按 PATH 找安装器，很快。
CLI_INSTALL_PREVIEW_TIMEOUT_SECONDS = 15.0
#: 登记票据只写内存表（同 Skill ``SKILL_INSTALL_APPROVAL_TIMEOUT_SECONDS``）。
CLI_INSTALL_APPROVAL_TIMEOUT_SECONDS = 15.0
#: commit 要等安装器跑完：宿主上限 600 秒（``CLI_INSTALL_TIMEOUT_SECS``），再留 30 秒给定位与登记。
CLI_INSTALL_COMMIT_TIMEOUT_SECONDS = 600.0 + 30.0

#: 预览结果的进程内缓存（commit 时组卡用）；超过上限淘汰最老的一条。宿主票据 10 分钟过期。
PREVIEW_CACHE_MAX = 64
PREVIEW_CACHE_TTL_SECONDS = 600.0

#: 宿主响应外层（``status`` 标签）。
INSTALL_STATUS_KEY = "status"
INSTALL_STATUS_OK = "ok"
INSTALL_STATUS_ERROR = "error"

#: commit 请求体里的用户选择（与宿主 ``InstallDecision`` 一致，只有这两个）。
INSTALL_DECISION_ONCE = "once"
INSTALL_DECISION_DENY = "deny"

#: 结果字段：安装被中断（宿主超时回收进程，或 sidecar 在 commit 期间被取消），可能留下没装完的文件。
#: 与宿主 ``CliInstallCommitResponse::Error.partial_install_hint``、前端结果卡常量同值。
PARTIAL_INSTALL_HINT_KEY = "partial_install_hint"
#: 宿主 commit 成功时的字段。
RESULT_INSTALLED_KEY = "installed"
RESULT_PATH_KEY = "path"
RESULT_NPX_KEY = "npx"
RESULT_NOTE_KEY = "note"
#: 失败结果（JSON）里的字段：前端结果卡读 ``error`` 显示说明。
RESULT_ERROR_KEY = "error"
RESULT_CODE_KEY = "code"
