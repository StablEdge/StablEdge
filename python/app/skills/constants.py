"""Constants for skill discovery and invocation."""

# 脚本上限与快照准备预算（Q-94）由 `protocol/skill-script-v1` 生成，宿主用的是同一份生成值；
# 这里按原名再导出，调用点不变。
from app.skills.generated_skill_script import (
    SKILL_SCRIPT_MAX_TIMEOUT_SECONDS,
    SKILL_SCRIPT_SANDBOX_PREPARE_WAIT_SECONDS,
    SKILL_SCRIPT_SNAPSHOT_PREPARE_BUDGET_SECONDS,
)

SKILL_ACTION_SEARCH = "search"
SKILL_ACTION_LOAD = "load"
SKILL_ACTION_LIST = "list"
# Level 3（技能自带的 reference / scripts / 模板）动作。为什么不是让模型用
# `read`/`shell_execute` 直接碰技能目录：见 `app.skills.bundled` 模块说明。
SKILL_ACTION_LIST_FILES = "list_files"
SKILL_ACTION_READ_FILE = "read_file"
SKILL_ACTION_READ_SECTION = "read_section"
SKILL_ACTION_COPY_FILE = "copy_file"
SKILL_ACTION_RUN_SCRIPT = "run_script"
SKILL_INSTALL_ACTION_PREVIEW = "preview"
SKILL_INSTALL_ACTION_COMMIT = "commit"
SKILL_INSTALL_TOOL_NAME = "skill_install"
DEFAULT_SKILL_SEARCH_TOP_K = 5
MAX_SKILL_SEARCH_TOP_K = 10

# Sidecar → Host Security Gateway。安装的下载、解压、原子发布和注册表写入
# 全部由 Host 完成；Sidecar 只能通过这几个受控入口请求能力。
SKILL_INSTALL_PREVIEW_ROUTE = "/secure/skills/install/preview"
SKILL_INSTALL_COMMIT_ROUTE = "/secure/skills/install/commit"
# 同一预览多候选一次提交（可选建合集）；请求 / 响应为 camelCase。
SKILL_INSTALL_COMMIT_MANY_ROUTE = "/secure/skills/install/commit-many"
SKILL_INSTALL_RESCAN_ROUTE = "/secure/skills/install/rescan"
# 弹确认卡前登记审批票据；commit / commit-many 需要审批时宿主凭它核销（与 Rust ROUTE_APPROVAL 一致）。
SKILL_INSTALL_APPROVAL_ROUTE = "/secure/skills/install/approval"
# 确认通过后注入工具 metadata 的审批身份 `{approval_id, thread_id}`；只是声明，授权以宿主票据为准。
SKILL_INSTALL_APPROVAL_METADATA_KEY = "skill_install_approval"
# Q375：预览风险含这些码时宿主强制逐次确认（真相源 Rust `approval_ticket::decide` 的 RISK_*）。
SKILL_INSTALL_FORCED_CONFIRM_RISK_CODES = frozenset({"installs_prerequisites", "needs_admin"})
SKILL_SCRIPT_EXECUTE_ROUTE = "/secure/skills/script/execute"
# sealed 企业 Skill：宿主按本地表 + 静态加密脚本仓执行（api/12 §5）；Sidecar 不传网络白名单。
SKILL_SCRIPT_EXECUTE_SEALED_ROUTE = "/secure/skills/script/execute-sealed"
SKILL_SCRIPT_GRANT_ROUTE = "/secure/skills/script/grant"
SKILL_SCRIPT_REVOKE_ROUTE = "/secure/skills/script/revoke"
# 只认宿主经管道自己发的请求（`app.api.transport.require_host_internal`），前端代发的一律 403。
SIDECAR_SKILL_INSTALL_VALIDATE_ROUTE = "/install/validate"
# Host → Sidecar 批量启用状态（宿主 user.db `skill_registry.enabled` 为唯一真相源）。
# 完整路径 `PUT /api/v1/skills/enabled-state`；路径与请求体字段一经发布不再改。
SIDECAR_SKILL_ENABLED_STATE_ROUTE = "/enabled-state"
# replace：`disabled` 是完整停用名单（整集替换）；patch：只改 `enabled` / `disabled` 里列出的名字。
SKILL_ENABLED_STATE_MODE_REPLACE = "replace"
SKILL_ENABLED_STATE_MODE_PATCH = "patch"

SKILL_INSTALL_PREVIEW_TIMEOUT_SECONDS = 120.0
SKILL_INSTALL_COMMIT_TIMEOUT_SECONDS = 120.0
# 批量：宿主逐个落盘后只 reload 一次，失败还要整体回滚再 reload，给足两轮时间。
SKILL_INSTALL_COMMIT_MANY_TIMEOUT_SECONDS = 300.0
SKILL_INSTALL_RESCAN_TIMEOUT_SECONDS = 30.0
SKILL_INSTALL_APPROVAL_TIMEOUT_SECONDS = 15.0
# 宿主准备阶段在 SKILL_SCRIPT_SNAPSHOT_PREPARE_BUDGET_SECONDS 内单独计时，超时返回
# SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT，先于这里的网关超时。
# Windows 首次在某个工作区运行时，宿主还要等后台铺持久授权，最多 SKILL_SCRIPT_SANDBOX_PREPARE_WAIT_SECONDS，
# 没铺完就返回 SKILL_SCRIPT_SANDBOX_PREPARING；这段等待也要算进单次请求，否则会被 HTTP 超时挤掉。
# 网关总超时 = 脚本上限 + 快照准备预算 + 铺授权等待（也是调网关的 HTTP 客户端超时）。
SKILL_SCRIPT_GATEWAY_TIMEOUT_SECONDS = float(
    SKILL_SCRIPT_MAX_TIMEOUT_SECONDS
    + SKILL_SCRIPT_SNAPSHOT_PREPARE_BUDGET_SECONDS
    + SKILL_SCRIPT_SANDBOX_PREPARE_WAIT_SECONDS
)
# 首次铺授权可能要几分钟（整个用户目录约 194 万个对象）：Sidecar 收到 PREPARING 就显示进度并重试
# 同一调用，累计不超过 SKILL_SCRIPT_SANDBOX_PREPARE_MAX_SECONDS；宿主每次最多挂起等待那么久，
# 所以重试之间只需短暂停顿，防止任务刚被取消时立即返回造成空转。
SKILL_SCRIPT_SANDBOX_PREPARE_RETRY_DELAY_SECONDS = 1.0
# 首次铺授权进度的自定义事件（``skill_script_sandbox_preparing``，真源在 ``app.agent.eventbus.names``）
# 在主对话里透传为状态条，前端按 status.sandboxPreparing 翻译。
SKILL_SCRIPT_SANDBOX_PREPARING_STATUS_KEY = "status.sandboxPreparing"
SKILL_SCRIPT_SANDBOX_PREPARING_CODE = "SKILL_SCRIPT_SANDBOX_PREPARING"
# 上次铺到一半中断了（停止、宿主被杀、断电），这次接着铺：同样重试、同样显示进度，但文案要说明是续铺，
# 免得用户以为卡住了或又从头开始。
SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING_CODE = "SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING"
SKILL_SCRIPT_SANDBOX_RESUMING_STATUS_KEY = "status.sandboxResuming"
SKILL_SCRIPT_MAX_ARGV_ITEMS = 64
SKILL_SCRIPT_MAX_ARG_BYTES = 8 * 1024
SKILL_SCRIPT_MAX_NETWORK_HOSTS = 16

SKILL_INSTALL_VALIDATION_FAILED = "SKILL_INSTALL_VALIDATION_FAILED"

# list 动作的分页与简介截断：目录是"可浏览索引"而非正文，简介必须截断、
# 结果必须分页——技能库可能有数千条，一次性全量输出会撑爆上下文。
SKILL_LIST_PAGE_SIZE = 50
SKILL_LIST_DESC_MAX_CHARS = 80

SKILL_SEARCH_NAME_WEIGHT = 8
SKILL_SEARCH_DESCRIPTION_WEIGHT = 3
SKILL_SEARCH_PATH_WEIGHT = 2
SKILL_SEARCH_MIN_TOKEN_LEN = 2

SKILL_SEARCH_EMPTY_QUERY_ERROR = "Error: query is required when action='search'."
SKILL_LOAD_MISSING_NAME_ERROR = "Error: skill_name is required when action='load'."
SKILL_UNKNOWN_ACTION_ERROR = "Error: unknown skill action."
SKILL_FILE_MISSING_NAME_ERROR = "Error: skill_name is required for list_files / read_file / copy_file."
SKILL_FILE_MISSING_PATH_ERROR = (
    "Error: path is required — give the file's path relative to the skill directory, e.g. 'reference.md'."
)
SKILL_SECTION_MISSING_ID_ERROR = (
    "Error: section_id is required for action='read_section'. "
    "Use the section ID shown by action='load'; heading is a compatibility fallback."
)
SKILL_PROGRESSIVE_SKILL_MD_READ_ERROR = (
    "Error: Progressive SKILL.md must be read by section. "
    "Use action='load' for the cover, then action='read_section' with a section_id."
)

# 复制到工作区的体积上限：字节要经 loopback JSON（base64 再涨三分之一）送回宿主
# 写盘，技能里真需要搬动的模板不会有这么大。
SKILL_COPY_MAX_BYTES = 20 * 1024 * 1024

# 技能附带文件（Q-81）：按块读字节，读到上限即中止，内存不随文件变大；
# 列举用的有序清单按技能目录缓存，靠各目录 mtime 快照判失效。快照里的 mtime
# 距建清单不足这个秒数时不入缓存（同一时钟刻度内的改动 mtime 可能不变）。
SKILL_BUNDLED_READ_CHUNK_BYTES = 64 * 1024
SKILL_BUNDLED_LIST_CACHE_MAX_ENTRIES = 64
SKILL_BUNDLED_LIST_RACY_SECONDS = 2.0

# 目录哈希（Q-75）：按块流式读，内存与单文件大小无关；按 stat 指纹缓存的 Skill 目录条数上限。
SKILL_DIR_HASH_READ_CHUNK_BYTES = 64 * 1024
SKILL_DIR_HASH_CACHE_MAX_ENTRIES = 4096

# watcher（Q-75）：单个 Skill 可达 5 万个文件，每秒只看顶层（user/、plugins/ 的子项与孙项）的 stat；
# 全树 stat 扫描的间隔按文件数摊开，平均每秒最多 stat 这么多个文件，并夹在 [轮询间隔, 上限] 之间。
SKILL_WATCH_POLL_INTERVAL_SECONDS = 1.0
SKILL_WATCH_DEBOUNCE_SECONDS = 0.75
SKILL_WATCH_STAT_FILES_PER_SECOND = 5_000
SKILL_WATCH_DEEP_SCAN_MAX_INTERVAL_SECONDS = 30.0
# 全量内容安全网（兜住保留大小与 mtime 的编辑）：只在总文件数不超过阈值时启用，否则每轮都要整读全部内容。
SKILL_WATCH_FULL_CHECK_INTERVAL_SECONDS = 60.0
SKILL_WATCH_FULL_CHECK_MAX_FILES = 5_000
