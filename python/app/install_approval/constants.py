"""安装审批卡（mcp_install 与 cli_install 共用）的常量：kind、subject、source 与载荷键名。

载荷形状写死在 ``mcp-cli`` 结构文档 §2.1，以后只能加可选字段，不能改名或删字段。
前端对应常量在 ``src/features/abilities/install-approval/constants.ts``，两边由测试对齐。
"""

from __future__ import annotations

#: 确认卡 kind：MCP 与 CLI 共用这一个。
APPROVAL_KIND_ABILITY_INSTALL = "ability_install"

SUBJECT_MCP = "mcp"
SUBJECT_CLI = "cli"
SUBJECTS: frozenset[str] = frozenset({SUBJECT_MCP, SUBJECT_CLI})

#: 条目来源：MCP 固定 ``config``；CLI 是安装器名。
SOURCE_CONFIG = "config"
SOURCE_WINGET = "winget"
SOURCE_NPM = "npm"
SOURCE_PIP = "pip"
#: 系统包管理器（以管理员身份装系统软件包）。
SOURCE_SYSTEM = "system"
SOURCES: frozenset[str] = frozenset({SOURCE_CONFIG, SOURCE_WINGET, SOURCE_NPM, SOURCE_PIP, SOURCE_SYSTEM})

#: 载荷键名。
KEY_KIND = "kind"
KEY_SUBJECT = "subject"
KEY_PREVIEW_TOKEN = "preview_token"
KEY_ITEMS = "items"
KEY_NAME = "name"
KEY_COMMAND = "command"
KEY_ARGS = "args"
KEY_ENV_NAMES = "env_names"
KEY_SOURCE = "source"
KEY_RISK = "risk"

#: CLI（W4b）风险码：宿主 ``src-tauri/src/cli/install/constants.rs`` 产出，sidecar 只透传、不判断。
#: npm 全局 / pip 可能从源码构建并执行安装脚本。
RISK_RUNS_INSTALL_SCRIPTS = "runs_install_scripts"
#: 已登记同名条目，安装后不改动原登记。
RISK_EXISTING_ENTRY_KEPT = "existing_entry_kept"
#: 以管理员身份安装：密码框弹在这台电脑的屏幕上，要有人在电脑前输入。宿主审批核验对带这个码的安装一律要用户本人点过的批准。
RISK_NEEDS_ADMIN = "needs_admin"
#: 装的是系统软件包，留在系统里，卸载应用时不会移除。
RISK_STAYS_IN_SYSTEM = "stays_in_system"
#: 开始安装后不能取消。
RISK_CANNOT_BE_CANCELLED = "cannot_be_cancelled"
#: 全部 CLI 风险码（与宿主 ``constants.rs`` 的 ``RISK_*``、前端 ``KNOWN_RISKS`` 里 CLI 的那几个同值，有测试对齐）。
CLI_RISKS: frozenset[str] = frozenset(
    {
        RISK_RUNS_INSTALL_SCRIPTS,
        RISK_EXISTING_ENTRY_KEPT,
        RISK_NEEDS_ADMIN,
        RISK_STAYS_IN_SYSTEM,
        RISK_CANNOT_BE_CANCELLED,
    }
)
#: CLI（pip / npm）与 MCP（uvx / npx）：智能应用控制开着，现装的扩展模块会被拦（宿主 ``src-tauri/src/sac/mod.rs``）。
#: 不进 ``CLI_RISKS``：那一组只对宿主 CLI 安装自己的 ``RISK_*``，这个码宿主放在 ``sac/mod.rs``，CLI 和 MCP 共用。
RISK_SAC_BLOCKS_NEW_MODULES = "sac_blocks_new_modules"

#: 事件附加字段：卡片只单次有效，不进「本次始终允许」/「本轮全部允许」。
EVENT_KEY_APPROVAL_SCOPE = "approval_scope"
APPROVAL_SCOPE_SINGLE_CALL = "single_call"
