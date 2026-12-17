//! 最终产物记录域常量。

pub const ROUTE_RECORD: &str = "/secure/agent-output/record";
pub const LEGACY_IMPORT_STATE_KEY: &str = "agent_output_manifest_import_v1";
pub const LEGACY_IMPORT_STATE_DONE: &str = "done";

pub const MAX_IDEMPOTENCY_KEY_CHARS: usize = 256;
pub const MAX_ID_CHARS: usize = 256;
pub const MAX_TITLE_CHARS: usize = 512;
pub const MAX_DESCRIPTION_CHARS: usize = 4096;
pub const MAX_SOURCE_CHARS: usize = 32;
/// 扩展名不在 `crate::media_types` 表里时落库的 `mime_type`；前端按空串走通用图标。
pub const UNKNOWN_MIME_TYPE: &str = "";
pub const DEFAULT_RECENT_LIMIT: u32 = 50;
pub const MAX_RECENT_LIMIT: u32 = 200;
/// 分页查询一次最多接受的分组下界个数（前端日期分组目前用 4 个）。
pub const MAX_RECENT_GROUP_BOUNDARIES: usize = 8;

pub const SOURCE_AGENT: &str = "agent";
pub const SOURCE_BROWSER: &str = "browser";
pub const SOURCE_GENERATED: &str = "generated";
pub const SOURCE_FOUND: &str = "found";
pub const SOURCE_IMPORT: &str = "import";
pub const SOURCE_MODIFIED: &str = "modified";
pub const SOURCE_OFFICE: &str = "office";
pub const SOURCE_REFERENCE: &str = "reference";
/// 研究子代理的调研报告（`security::subagent_report`）。
pub const SOURCE_SUBAGENT_REPORT: &str = "subagent_report";

pub const ALLOWED_SOURCES: &[&str] = &[
    SOURCE_AGENT,
    SOURCE_BROWSER,
    SOURCE_FOUND,
    SOURCE_GENERATED,
    SOURCE_IMPORT,
    SOURCE_MODIFIED,
    SOURCE_OFFICE,
    SOURCE_REFERENCE,
    SOURCE_SUBAGENT_REPORT,
];

/// 文件本身由智能体产出的来源；只有这些在删除产物时连同文件一起删。
/// 找到 / 引用 / 修改是用户已有的文件，删除产物只摘掉索引。
pub const FILE_OWNED_SOURCES: &[&str] = &[
    SOURCE_AGENT,
    SOURCE_BROWSER,
    SOURCE_GENERATED,
    SOURCE_IMPORT,
    SOURCE_OFFICE,
    SOURCE_SUBAGENT_REPORT,
];

pub mod codes {
    pub const DB_FAILED: &str = "AGENT_OUTPUT_DB_FAILED";
    pub const IO_FAILED: &str = "AGENT_OUTPUT_IO_FAILED";
    pub const MANIFEST_IMPORT_FAILED: &str = "AGENT_OUTPUT_MANIFEST_IMPORT_FAILED";
    pub const PATH_IS_DIRECTORY: &str = "AGENT_OUTPUT_PATH_IS_DIRECTORY";
    pub const PATH_NOT_FOUND: &str = "AGENT_OUTPUT_PATH_NOT_FOUND";
    pub const UNAUTHORIZED: &str = "AGENT_OUTPUT_UNAUTHORIZED";
    pub const VALIDATION_FAILED: &str = "AGENT_OUTPUT_VALIDATION_FAILED";
}
