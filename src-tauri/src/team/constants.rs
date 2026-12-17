//! Agent Team 角色库与团队定义的常量。界面上的上限从 `team_policy` 命令取，不另抄一份。

pub const TEAM_DB_FILE: &str = "team.db";
pub const TEAM_SCHEMA_VERSION: u32 = 9;
/// `app_meta` 里记「预设团队是否已认领」的键；不进 schema 版本，旧版本看不见也不受影响。
pub const PRESET_SEED_KEY: &str = "preset_seed_claimed";

/// 一个团队最多多少人，含负责人。
pub const TEAM_MAX_PEOPLE: usize = 12;
/// 负责人之外最多多少名成员。
pub const TEAM_MAX_MEMBERS: usize = TEAM_MAX_PEOPLE - 1;
/// 负责人至少要有一个能派活的成员。
pub const TEAM_MIN_MEMBERS: usize = 1;

/// 角色名与团队名的字数上限。
pub const NAME_MAX_CHARS: usize = 40;
/// 角色描述会进负责人的工具描述，太长会拖累提示词缓存。
pub const DESCRIPTION_MAX_CHARS: usize = 200;
/// 角色层正文的字数上限；约束层与安全边界不算在内。
pub const ROLE_PROMPT_MAX_CHARS: usize = 8_000;
pub const MODEL_KEY_MAX_CHARS: usize = 200;
/// 外观部件 id（形状、颜色、眼睛、嘴巴）的长度上限；宿主不认识具体部件，前端回落默认。
pub const APPEARANCE_PART_MAX_CHARS: usize = 32;
pub const ID_MAX_CHARS: usize = 64;
/// 对话 thread id 的长度上限。
pub const THREAD_ID_MAX_CHARS: usize = 128;

/// 团队 token 预算的取值范围；`BUDGET_TOKENS_UNLIMITED` 表示不限。
pub const BUDGET_TOKENS_UNLIMITED: i64 = 0;
pub const BUDGET_TOKENS_MIN: i64 = 1_000;
pub const BUDGET_TOKENS_MAX: i64 = 100_000_000;

/// 列表最多返回这么多行。
pub const LIST_LIMIT: u32 = 500;

/// 只读档位允许的工具（Agent Lite 的工具名）；只读角色拿到的是其中的只读动作，由 sidecar 收窄。
/// 派活、询问用户、任务清单、插件工作区与插件 Worker 不给成员，不在任何档位里。
pub const READONLY_TOOLS: &[&str] = &[
    "text_file",
    "office",
    "pdf_read",
    "web_search",
    "fetch_page",
    "browser",
    "analyze_image",
    "calculator",
    "skill",
];
/// 可操作档位在只读之上多出的工具。
pub const OPERABLE_EXTRA_TOOLS: &[&str] = &[
    "terminal",
    "take_screenshot",
    "creative_image",
    "skill_install",
    "secret_env",
    "artifact_report",
    "rule_proposal",
    // 本地 MCP 会拉起外部进程；Python 侧在团队轮次仍会拒绝调用，这里只登记档位归属。
    "mcp",
];
/// v4 之前的细粒度工具 id → 现在的工具名；迁移时改写已存的角色。
pub const LEGACY_TOOL_IDS: &[(&str, &str)] = &[
    ("text_file.read", "text_file"),
    ("text_file.search", "text_file"),
    ("text_file.write", "text_file"),
    ("terminal.execute", "terminal"),
];
/// 角色记忆：单条字数、每个角色的条数、标签个数与长度、一次检索返回的条数。
pub const ROLE_MEMORY_TEXT_MAX_CHARS: usize = 2_000;
pub const ROLE_MEMORY_MAX_ENTRIES: i64 = 200;
pub const ROLE_MEMORY_TAGS_MAX: usize = 8;
pub const ROLE_MEMORY_TAG_MAX_CHARS: usize = 32;
pub const ROLE_MEMORY_SEARCH_LIMIT_MAX: u32 = 50;
/// 任务卡片：标题取任务首行；超长的任务、交付、原因与步骤截断保存，不报错。
pub const TASK_TITLE_MAX_CHARS: usize = 80;
pub const TASK_DETAIL_MAX_CHARS: usize = 8_000;
pub const TASK_RESULT_MAX_CHARS: usize = 12_000;
pub const TASK_REASON_MAX_CHARS: usize = 2_000;
pub const TASK_PROGRESS_TEXT_MAX_CHARS: usize = 300;
pub const TASK_PROGRESS_MAX: usize = 120;
pub const TASK_FILES_MAX: usize = 50;
/// 角色经验：每个角色的条数（满了淘汰最没用的）、标题与正文的字数（超长截断）、关键词个数与长度、
/// 一次最多取几条相关的。
pub const EXPERIENCE_MAX_ENTRIES: i64 = 50;
pub const EXPERIENCE_TITLE_MAX_CHARS: usize = 80;
pub const EXPERIENCE_BODY_MAX_CHARS: usize = 1_000;
pub const EXPERIENCE_KEYWORDS_MAX: usize = 8;
pub const EXPERIENCE_KEYWORD_MAX_CHARS: usize = 24;
pub const EXPERIENCE_RELATED_LIMIT_MAX: u32 = 10;
/// 角色私有资料：放在 `<user_root>/team/roles/<角色 id>/knowledge/`；单个文件、文件数与总量的上限。
pub const ROLE_DATA_DIR: &str = "team/roles";
pub const KNOWLEDGE_DIR: &str = "knowledge";
pub const KNOWLEDGE_FILE_MAX_BYTES: u64 = 20 * 1024 * 1024;
pub const KNOWLEDGE_FILES_MAX: usize = 200;
pub const KNOWLEDGE_TOTAL_MAX_BYTES: u64 = 500 * 1024 * 1024;
/// sidecar 解析资料后写的索引（在 `knowledge/` 旁边），宿主列文件时只读其中的「读不读得出文字」。
pub const KNOWLEDGE_INDEX_FILE: &str = "knowledge.index.json";
/// 上传后等 sidecar 解析的时长；超时不算失败，列表里先显示为「还没解析」。
pub const KNOWLEDGE_INDEX_TIMEOUT_SECS: u64 = 120;

/// 不再开放给角色的工具：用户的长期记忆与对话记录不给团队成员读写。v5 迁移时从已存角色里去掉。
pub const RETIRED_TOOL_IDS: &[&str] = &["memory", "conversation"];
