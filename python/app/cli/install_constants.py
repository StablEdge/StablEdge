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
#: 系统包管理器：宿主经带图形授权的提权程序，以管理员身份执行系统自带的安装器（宿主 ``system_pkg.rs``）。
SOURCE_SYSTEM = "system"
NPM_MODE_GLOBAL = "global"
NPM_MODE_NPX = "npx"
#: 全部已知来源；顺序就是工具说明和来源枚举里的顺序。宿主给的清单里不在这里的名字会被忽略。
CLI_INSTALL_KNOWN_SOURCES: tuple[str, ...] = (SOURCE_WINGET, SOURCE_NPM, SOURCE_PIP, SOURCE_SYSTEM)
#: 宿主没有给清单（单独跑 sidecar、跑测试）时用的来源；:class:`CliInstallToolInput` 的 ``source`` 取值与它一致。
#: 系统包管理器不在缺省里：只有宿主确认这台机器上有时才给。
CLI_INSTALL_DEFAULT_SOURCES: tuple[str, ...] = (SOURCE_WINGET, SOURCE_NPM, SOURCE_PIP)
#: 宿主启动 sidecar 时用这个环境变量告诉它「这台机器上能用哪些来源」，值是来源名用分隔符连起来
#: （与宿主 ``src-tauri/src/cli/install/platform.rs`` 的 ``ENV_CLI_INSTALL_SOURCES`` /
#: ``CLI_INSTALL_SOURCES_SEPARATOR`` 同值）。读法见 :mod:`app.cli.install_sources`。
CLI_INSTALL_SOURCES_ENV = "STABLEDGE_CLI_INSTALL_SOURCES"
CLI_INSTALL_SOURCES_SEPARATOR = ","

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
#: 等得更久的来源。系统包管理器：宿主最长等 1800 秒（``SYSTEM_INSTALL_TIMEOUT_SECS``，含等用户输管理员密码），
#: 同样再留 30 秒。不在表里的来源用 :data:`CLI_INSTALL_COMMIT_TIMEOUT_SECONDS`。
CLI_INSTALL_COMMIT_TIMEOUT_SECONDS_BY_SOURCE: dict[str, float] = {SOURCE_SYSTEM: 1800.0 + 30.0}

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
