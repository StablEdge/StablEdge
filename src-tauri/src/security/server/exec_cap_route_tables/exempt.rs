//! 非执行类路由的豁免登记（office 族以外；office 族见 [`super::office::EXEMPT`]），
//! 由 [`super`] 拼成总表 `EXEMPT`。

/// office 族以外的豁免登记：(路由，原因)。
pub(super) const EXEMPT_BASE: &[(&str, &str)] = &[
    ("/secure/file/read", "文件读写保留"),
    ("/secure/file/write", "文件读写保留"),
    ("/secure/file/list", "文件读写保留"),
    ("/secure/search", "本地文件检索，只读"),
    (
        "/secure/secret-env/list",
        "只列元数据；外部会话以 ISSUE_SECRET_ENV_DENIED 拒绝，注入另有外部会话跳过",
    ),
    ("/secure/terminal/read", "读已有终端输出，不执行"),
    ("/secure/terminal/wait", "等已有命令，不执行"),
    ("/secure/terminal/kill", "结束进程，不执行"),
    ("/secure/screenshot", "截本机屏幕，只读"),
    ("/secure/config/scope", "配置读取"),
    ("/secure/path/classify", "路径判定"),
    ("/secure/path/grant", "路径授权走审批卡"),
    (
        "/secure/cicd",
        "代码托管通道保留（另有 external_gate::guard_cicd）",
    ),
    ("/secure/worktree/create", "工作树管理（git 元数据）"),
    ("/secure/worktree/finish", "工作树管理（git 元数据）"),
    ("routes::subagent_report:/secure/subagent-report/write", "报告文件"),
    ("routes::subagent_report:/secure/subagent-report/delete", "报告文件"),
    (
        "routes::subagent_report:/secure/subagent-report/save",
        "报告存入项目：只复制本对话的报告，写入走文件网关",
    ),
    ("/secure/sandbox/acquire", "沙箱分支管理"),
    ("/secure/sandbox/dequeue", "沙箱分支管理"),
    ("/secure/sandbox/commit", "沙箱分支管理（越档重校）"),
    ("/secure/sandbox/release", "沙箱分支管理"),
    ("/secure/sandbox/list", "沙箱分支管理"),
    ("/secure/sandbox/gc", "沙箱分支管理"),
    ("/secure/sandbox/branch/create", "沙箱分支管理"),
    ("/secure/sandbox/branch/list", "沙箱分支管理"),
    ("/secure/sandbox/branch/delete", "沙箱分支管理"),
    ("/secure/sandbox/branch/merge", "沙箱分支管理（越档重校）"),
    ("/secure/sandbox/apply", "沙箱分支管理（越档重校）"),
    ("/secure/subagent-activity/register", "子代理登记"),
    ("/secure/subagent-activity/unregister", "子代理登记"),
    ("/secure/keyring/get", "凭据元数据"),
    ("/secure/keyring/list", "凭据元数据"),
    ("/secure/memory/read", "记忆"),
    ("/secure/memory/append", "记忆"),
    ("/secure/memory/duplicate", "记忆"),
    ("/secure/memory/search", "记忆"),
    ("/secure/memory/get", "记忆"),
    ("/secure/memory/update", "记忆"),
    ("/secure/memory/forget", "记忆"),
    ("/secure/memory/thread/list", "记忆"),
    ("/secure/memory/thread/append", "记忆"),
    ("/secure/memory/thread/update", "记忆"),
    ("/secure/memory/thread/forget", "记忆"),
    ("/secure/rule-proposal/preview", "规则提案走审批"),
    ("/secure/rule-proposal/inspect", "规则提案走审批"),
    ("/secure/rule-proposal/decide", "规则提案走审批"),
    ("/secure/rule-proposal/timeout", "规则提案走审批"),
    ("/secure/cache-boundary/read", "上下文缓存"),
    ("/secure/cache-boundary/commit", "上下文缓存"),
    ("/secure/context-cycle/read", "上下文缓存"),
    ("/secure/context-cycle/commit", "上下文缓存"),
    ("/secure/agent/credential-lease", "模型凭据租约"),
    ("/secure/subagent-state", "子代理状态"),
    ("/secure/subagent-idle", "子代理状态"),
    ("/secure/team/role-memory", "团队记忆"),
    ("/secure/team/task", "团队任务"),
    ("/secure/issue", "issue 通道保留"),
    (
        "routes::issue_agent_routes:/secure/issue/inbox",
        "只读待办列表；外部任务会话以 ISSUE_AGENT_INBOX_DENIED 拒绝",
    ),
    (
        "routes::issue_agent_routes:/secure/issue/inbox/summary",
        "只读待办计数；外部任务会话以 ISSUE_AGENT_INBOX_DENIED 拒绝",
    ),
    (
        "routes::issue_agent_routes:/secure/issue/person/lookup",
        "只读查人、不落库；外部任务会话以 ISSUE_AGENT_INBOX_DENIED 拒绝",
    ),
    (
        "routes::issue_agent_routes:/secure/issue/ext/decide",
        "外部审批同意 / 拒绝，不是执行类；外部任务 / 渠道 / 远端会话与没有本轮记录的调用按 ext_decide_gate 真值表以 ISSUE_ACTION_NEEDS_CONFIRMATION 拒绝",
    ),
    (
        "routes::issue_agent_routes:/secure/issue/ext/context",
        "外部审批的 Agent 上下文包登记（只写本机审计上传队列），不是执行类；外部任务 / 渠道 / 远端会话按 ext_decide_gate 拒绝",
    ),
    ("/secure/issue/exec-gate", "判定查询本身（含封顶类别查询）"),
    (
        "/secure/issue/exec-gates",
        "批量判定查询本身（只读，同 exec-gate）",
    ),
    (
        "routes::issue_agent_routes:/secure/issue/session-origin",
        "只读，审批卡来源标注",
    ),
    ("/secure/team/role-experience", "团队经验"),
    ("/secure/project-instructions/read", "规则读取"),
    ("crate::agent_output::constants::ROUTE_RECORD", "产物登记"),
    ("/secure/recall/conversation/search", "对话检索"),
    ("/secure/recall/conversation/get", "对话读取"),
    ("/secure/recall/conversation/status", "对话状态"),
    ("/secure/plugin/pack", "插件打包（文件）"),
    (
        "routes::plugin_activation:/secure/plugin/activation/check",
        "Q314 接入卡片前的只读判定，不写接入状态（写入走 Tauri 命令 plugin_thread_activate）",
    ),
    ("/secure/skills/script/grant", "授权登记，不执行"),
    ("/secure/skills/script/revoke", "授权撤销，不执行"),
    ("/health", "健康检查"),
    (
        "routes::peer:/secure/peer/send",
        "跨对话消息（另有 external_gate）",
    ),
    (
        "routes::peer:/secure/peer/reply",
        "跨对话消息（另有 external_gate）",
    ),
    (
        "routes::peer:/secure/peer/create",
        "跨对话消息（另有 external_gate）",
    ),
    ("routes::peer:/secure/peer/create/target", "解析目标，只读"),
    (
        "crate::thread_question::routes::ROUTE_QUESTION_ASK",
        "问题表",
    ),
    (
        "crate::thread_question::routes::ROUTE_QUESTION_LIST",
        "问题表",
    ),
    (
        "crate::thread_question::routes::ROUTE_QUESTION_RESOLVE",
        "问题表",
    ),
    (
        "crate::thread_question::routes::ROUTE_QUESTION_CARD_ANSWERED",
        "问题表",
    ),
    (
        "crate::thread_question::routes::ROUTE_QUESTION_CARD_MIRROR",
        "问题表（对话卡片只读镜像：只入队、后台写库，不执行）",
    ),
    (
        "crate::task_sched::thread::routes::ROUTE_SCHEDULE_PREVIEW",
        "对话定时（只算不写）",
    ),
    (
        "crate::task_sched::thread::routes::ROUTE_SCHEDULE_CREATE",
        "对话定时（登记，走确认卡）",
    ),
    (
        "crate::task_sched::thread::routes::ROUTE_SCHEDULE_LIST",
        "对话定时（只读）",
    ),
    (
        "crate::task_sched::thread::routes::ROUTE_SCHEDULE_DELETE",
        "对话定时（删本对话的项）",
    ),
    (
        "routes::skill_install::ROUTE_PREVIEW",
        "Skill 安装（文件，走审批）",
    ),
    (
        "routes::skill_install::ROUTE_COMMIT",
        "Skill 安装（文件，走审批）",
    ),
    (
        "routes::skill_install::ROUTE_COMMIT_MANY",
        "Skill 安装（文件，走审批）",
    ),
    ("routes::skill_install::ROUTE_RESCAN", "Skill 安装（文件）"),
    (
        "routes::skill_install::ROUTE_APPROVAL",
        "登记待审批票据（内存），不执行安装",
    ),
    ("routes::mcp::ROUTE_INDEX", "MCP 目录，不调用工具"),
    ("routes::mcp::ROUTE_SEARCH", "MCP 目录，不调用工具"),
    ("routes::mcp::ROUTE_DESCRIBE", "MCP 定义，不调用工具"),
    ("routes::mcp::ROUTE_CANCEL", "取消调用"),
    ("routes::mcp::ROUTE_PROGRESS", "调用进度"),
    (
        "routes::mcp_install::ROUTE_INSTALL_PREVIEW",
        "只解析校验配置、签发一次性预览令牌（内存），不写库、不起进程",
    ),
    (
        "routes::mcp_install::ROUTE_INSTALL_COMMIT",
        "只写 user.db，一律 enabled=0、trusted=0，不起进程；启用只能由用户在界面走 Tauri 命令；\
         外部会话在 handler 内按来源拒绝",
    ),
    (
        "routes::mcp_install::ROUTE_INSTALL_APPROVAL",
        "只在内存审批票据表登记一张待作答票据（绑定由宿主按预览令牌推导），不写库、不起进程；\
         作答只能由用户经 Tauri 命令写入",
    ),
    (
        "routes::cli::ROUTE_INDEX",
        "只读 cli_tools.json 登记表，不执行",
    ),
    (
        "routes::cli::ROUTE_INSTALL_PREVIEW",
        "只读登记表、按 PATH 定位安装器、签发一次性预览令牌（内存），不执行安装器",
    ),
    (
        "routes::cli::ROUTE_INSTALL_APPROVAL",
        "只在内存审批票据表登记一张待作答票据（绑定由宿主按预览令牌推导），不执行安装器；\
         作答只能由用户经 Tauri 命令写入",
    ),
    (
        "routes::cloud_drive::ROUTE_CLOUD_DRIVE_DOWNLOAD",
        "云盘文件",
    ),
    ("routes::cloud_drive::ROUTE_CLOUD_DRIVE_UPLOAD", "云盘文件"),
    (
        "routes::media_transcribe::ROUTE_MEDIA_TRANSCRIBE",
        "音视频转写：只读工作区文件，宿主转码识别，不执行命令",
    ),
    (
        "routes::theme::ROUTE_THEME_CURRENT",
        "用户主题：只读当前主题与 token 白名单",
    ),
    (
        "routes::theme::ROUTE_THEME_PACK",
        "主题打包（文件）：只写 .sdt 包并出检查报告，不导入、不执行",
    ),
    (
        "routes::theme::ROUTE_THEME_OPEN_PREVIEW",
        "只让界面弹出主题导入确认弹窗，导入与应用由用户在界面上点",
    ),
];
