//! 功力包命令的错误码、上限与文件格式常量。
//!
//! 错误码与前端 `src/platform/errorCodes.ts` 的同名常量一一对齐，登记见 `docs/error-codes.md` §50。

/// 包 id 不存在（已被删除）。
pub const POWER_PACK_NOT_FOUND: &str = "POWER_PACK_NOT_FOUND";
/// 草稿不合法：名字为空或过长、说明 / 图标过长、成员为空串、重复、种类不认识或超过上限。
pub const POWER_PACK_INVALID: &str = "POWER_PACK_INVALID";
/// 新名字与另一个包重名（去首尾空白、不区分 ASCII 大小写）。
pub const POWER_PACK_NAME_TAKEN: &str = "POWER_PACK_NAME_TAKEN";
/// 导入文件读不懂：不是 JSON、格式标识或版本不对、超过大小上限、包内容不合法。
pub const POWER_PACK_IMPORT_INVALID: &str = "POWER_PACK_IMPORT_INVALID";
/// 读写 user.db 失败（开库、SQL、后台线程）。
pub const POWER_PACK_STORE_FAILED: &str = "POWER_PACK_STORE_FAILED";

/// 每包最多几项成员（用户 11-18 定）。
pub const MEMBER_LIMIT: usize = 12;
/// 名字、说明、图标、成员身份与展示名的字符上限（按 Unicode 字符计）。
pub const NAME_MAX_CHARS: usize = 40;
pub const DESCRIPTION_MAX_CHARS: usize = 200;
pub const ICON_MAX_CHARS: usize = 16;
pub const TARGET_MAX_CHARS: usize = 256;
pub const TITLE_MAX_CHARS: usize = 80;
/// 成员 `install_hint` 是对方附的 JSON 文本，超长的直接丢掉（只是提示，不影响导入）。
pub const INSTALL_HINT_MAX_CHARS: usize = 1_024;

/// 成员种类的 wire 值。插件 / MCP / CLI 与 `CapabilityRefKind` 同值；Skill 用名字，合集用 id，
/// 云端知识库文件夹用 UUID。0.4.5 不收本地知识库与参考文件（挪到 0.4.6）。
pub const KIND_SKILL: &str = "skill";
pub const KIND_SKILL_BUNDLE: &str = "skill_bundle";
pub const KIND_PLUGIN: &str = "plugin";
pub const KIND_MCP_SERVER: &str = "mcp_server";
pub const KIND_MCP_TOOL: &str = "mcp_tool";
pub const KIND_CLI: &str = "cli";
pub const KIND_KB_FOLDER: &str = "kb_folder";
pub const MEMBER_KINDS: &[&str] = &[
    KIND_SKILL,
    KIND_SKILL_BUNDLE,
    KIND_PLUGIN,
    KIND_MCP_SERVER,
    KIND_MCP_TOOL,
    KIND_CLI,
    KIND_KB_FOLDER,
];

/// 导出文件的格式标识与版本；导入只认这一对。
pub const FILE_FORMAT: &str = "stabledge.power-pack";
pub const FILE_FORMAT_VERSION: u32 = 1;
/// 导入文本上限：与「发给同事」的正文上限一致，包卡片能整份放进一条消息。
pub const IMPORT_MAX_BYTES: usize = 64 * 1024;
/// 导入时重名自动加序号：`名字 (2)`、`名字 (3)`……最多试到这个数，仍重名就报重名。
pub const IMPORT_RENAME_MAX_SUFFIX: u32 = 99;
