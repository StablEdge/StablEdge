//! carrier 派生与 declared 关联判定的口径常量（契约 11-05 22:00 修订）。

use crate::storage::db::skill_ability_link::{TARGET_KIND_CLI, TARGET_KIND_MCP};

/// 同一 Skill 同时有多种携带关联时的取值优先级：靠前者胜出（cli 优先于 mcp）。
pub const CARRIER_PRIORITY: &[&str] = &[TARGET_KIND_CLI, TARGET_KIND_MCP];

/// 已知的「CLI 自带 Skill」目录（相对用户主目录的路径段）。来源在其下的 Skill 判为 CLI 携带。
pub const KNOWN_CLI_SKILL_DIRS: &[&[&str]] = &[&[".agents", "skills"]];

/// 来源在已知 CLI 目录下、但 SKILL.md 没声明 `requires.bins` 时写入的 CLI 名占位。
pub const UNKNOWN_CLI_REF: &str = "__unknown_cli__";

/// 启动 / reload 后补写只覆盖这些来源（plugin / builtin 等不判定）。
pub const BACKFILL_SOURCES: &[&str] = &["upload", "agent", "local", "thirdparty", "marketplace"];

/// SKILL.md 只读开头这么多字节来取 frontmatter，防止超大文件拖慢补写。
pub const SKILL_MD_READ_LIMIT_BYTES: u64 = 64 * 1024;
pub const SKILL_MD_FILE_NAME: &str = "SKILL.md";
pub const FRONTMATTER_FENCE: &str = "---";

/// frontmatter 路径：`metadata.requires.bins` / `metadata.requires.mcp`。
pub const FM_METADATA_KEY: &str = "metadata";
pub const FM_REQUIRES_KEY: &str = "requires";
pub const FM_BINS_KEY: &str = "bins";
pub const FM_MCP_KEY: &str = "mcp";

/// 单个 Skill 每类目标最多记录的条数和单个目标名的最大长度（超出的丢弃）。
pub const MAX_DECLARED_TARGETS: usize = 32;
pub const MAX_TARGET_REF_CHARS: usize = 128;
