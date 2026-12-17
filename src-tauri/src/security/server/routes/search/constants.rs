//! `/secure/search` 的固定排除名单与提示文案（零魔法值，单一来源）。
//!
//! 检索默认带 `--no-ignore --hidden`（`.gitignore` 命中的文件和点文件都搜），再按这里的名单
//! 固定跳过体量大、几乎从不需要搜的目录和应用私有目录。名单与文件监听（`fs_watch`）同源。

use crate::fs_watch::constants::{
    BUILD_OUTPUT_DIRS, COMMON_FIXED_IGNORED_DIRS, FIXED_IGNORED_DIRS,
};

/// 名单里唯一的通配符：只出现在末尾，表示「以前面这段开头」（大小写不敏感）。
pub(super) const NAME_WILDCARD: char = '*';

/// 构建产物目录。`fs_watch` 按前缀 `target` 忽略（会连 `targets/` 一起忽略），检索要更窄：
/// 只排 `target` 与 `target-*`。
const BUILD_TARGET_DIRS: &[&str] = &["target", "target-*"];

/// 临时工作树目录（对应 `fs_watch::constants::WORKTREE_DIR_PREFIX` 加通配符）。
const WORKTREE_DIRS: &[&str] = &["wt-*"];

/// 固定排除、并在结果提示里点名的目录（只排目录，不误伤同名文件）。按分组拼接，
/// 顺序即提示里的顺序。
pub(super) const NAMED_EXCLUDE_GROUPS: &[&[&str]] = &[
    FIXED_IGNORED_DIRS,
    BUILD_TARGET_DIRS,
    COMMON_FIXED_IGNORED_DIRS,
    BUILD_OUTPUT_DIRS,
    WORKTREE_DIRS,
];

/// 固定排除、但不在提示里点名的应用私有目录与项目标记（`.sd` 是文件，所以文件和目录都排）。
pub(super) const PRIVATE_EXCLUDED_NAMES: &[&str] =
    crate::security::fs_guard::PRIVATE_DATA_COMPONENTS;

/// rg 大小写不敏感的 glob 参数。
pub(super) const FLAG_IGLOB: &str = "--iglob";
/// glob 取反前缀（排除）。
pub(super) const GLOB_NEGATE: &str = "!";
/// gitignore 语义下 glob 末尾的 `/` 表示只匹配目录。
pub(super) const GLOB_DIR_SUFFIX: &str = "/";
/// 用户 glob 里的路径分隔符（拆段判断是否点名了某个排除目录）。
pub(super) const GLOB_SEPARATORS: &[char] = &['/', '\\'];

/// 单行超过这么多字节时只给预览（压缩包、压缩后的 JS 一行几 MB，会撑爆输出）。
pub(super) const MAX_COLUMNS: usize = 500;
/// 内容检索跳过大于此值的文件（rg `--max-filesize` 的写法）。
pub(super) const MAX_FILESIZE: &str = "10M";

/// 跳过目录提示的开头与结尾；中间是逗号分隔的目录名。以 `[` 开头，前端计数时不把它当命中。
pub(super) const SKIPPED_DIRS_NOTICE_HEAD: &str = "[已跳过这些目录 / skipped directories: ";
pub(super) const SKIPPED_DIRS_NOTICE_TAIL: &str =
    "。需要搜这些目录时把 path 指到里面 / to search one of them, point path inside it]";
pub(super) const SKIPPED_DIRS_SEPARATOR: &str = ", ";

/// 截断提示里「显示 / 总行数」之后的单位（前缀 `TRUNCATED_MORE_MATCHES` 留在 `output.rs`：
/// 前端 `searchOutputParity.test.ts` 读那个文件锁定原文）。
pub(super) const TRUNCATED_COUNT_UNIT: &str = "lines shown";
