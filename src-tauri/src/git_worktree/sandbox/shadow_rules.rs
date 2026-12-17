//! 影子仓库的排除规则：内置清单、设置里补充的规则、自动排除的嵌套仓库与过大文件（§2.4.4）。
//!
//! 全部写进影子仓库的 `info/exclude`（槽位工作树共用）；项目里的 `.gitignore` 由 git 自己读。

use std::path::{Path, PathBuf};

use super::super::{WorktreeError, ERROR_GIT_FAILED};
use super::shadow::{ERROR_SHADOW_TOO_LARGE, MAX_NEW_FILES};

/// 内置排除清单：依赖、编译产物、虚拟环境与缓存。
pub(super) const DEFAULT_EXCLUDES: &[&str] = &[
    "node_modules/",
    "target/",
    // 改名的 cargo 产物目录（`CARGO_TARGET_DIR=target-xxx`、门禁脚本的临时目录）。
    "target-*/",
    ".cargo-*/",
    "*-target/",
    "gate_*/",
    "dist/",
    "build/",
    ".venv/",
    "venv/",
    "__pycache__/",
    ".pytest_cache/",
    ".mypy_cache/",
    ".next/",
    ".gradle/",
    ".DS_Store",
    "Thumbs.db",
    ".stabledge*/.cache/",
];
/// 单个文件超过这个大小不进快照（§8「单文件大小有上限」）。
pub const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;
pub const MAX_USER_RULES: usize = 100;
pub const USER_RULE_MAX_CHARS: usize = 200;
const USER_RULES_FILE: &str = "stabledge-excludes";
const EXCLUDE_FILE: [&str; 2] = ["info", "exclude"];
/// gitignore 里有特殊含义、写精确路径时要转义的字符。
const GLOB_SPECIAL: &[char] = &['*', '?', '[', '\\', ' '];
/// `ls-files -o` 把嵌套仓库列成以它结尾的目录。
const DIR_SUFFIX: char = '/';
/// 快照过大时列出文件最多的几个顶层目录。
const TOP_DIRS_SHOWN: usize = 5;
/// 直接放在项目根下的文件在统计里的名字。
const ROOT_FILES_LABEL: &str = "(项目根)";

pub(super) fn io_error(what: &str, error: std::io::Error) -> WorktreeError {
    WorktreeError::new(ERROR_GIT_FAILED, format!("{what}失败: {error}"))
}

/// 用户补充的规则：去首尾空白、去空行与含换行的，超长的丢掉，最多 [`MAX_USER_RULES`] 条。
pub fn normalize_rules(rules: &[String]) -> Vec<String> {
    rules
        .iter()
        .map(|rule| rule.trim())
        .filter(|rule| !rule.is_empty() && !rule.contains(['\n', '\r', '\0']))
        .filter(|rule| rule.chars().count() <= USER_RULE_MAX_CHARS)
        .take(MAX_USER_RULES)
        .map(str::to_string)
        .collect()
}

/// 精确路径写成锚定在项目根的 gitignore 规则。
pub(super) fn exact_rule(path: &str) -> String {
    let mut out = String::with_capacity(path.len() + 1);
    out.push('/');
    for c in path.chars() {
        if GLOB_SPECIAL.contains(&c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

pub(super) fn load(git_dir: &Path) -> Vec<String> {
    let text = std::fs::read_to_string(git_dir.join(USER_RULES_FILE)).unwrap_or_default();
    text.lines().map(str::to_string).collect()
}

pub(super) fn save(git_dir: &Path, rules: &[String]) -> Result<(), WorktreeError> {
    std::fs::write(
        git_dir.join(USER_RULES_FILE),
        normalize_rules(rules).join("\n"),
    )
    .map_err(|e| io_error("保存排除规则", e))
}

fn exclude_path(git_dir: &Path) -> PathBuf {
    EXCLUDE_FILE
        .iter()
        .fold(git_dir.to_path_buf(), |dir, part| dir.join(part))
}

pub(super) fn write_exclude(
    git_dir: &Path,
    rules: &[String],
    auto: &[String],
) -> Result<(), WorktreeError> {
    let mut text = String::from("# StablEdge 影子仓库排除规则（每次快照重写）\n# 内置\n");
    let mut push = |line: &str| {
        text.push_str(line);
        text.push('\n');
    };
    DEFAULT_EXCLUDES.iter().for_each(|rule| push(rule));
    push("# 设置里补充的规则");
    rules.iter().for_each(|rule| push(rule));
    push("# 嵌套的 git 仓库与过大的文件");
    auto.iter().for_each(|path| push(&exact_rule(path)));
    let path = exclude_path(git_dir);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| io_error("创建 info 目录", e))?;
    }
    std::fs::write(&path, text).map_err(|e| io_error("写排除规则", e))
}

/// `ls-files -o` 的结果里真正要进快照的文件数：嵌套仓库（以 `/` 结尾）会被自动排除，不算。
pub(super) fn new_file_count(candidates: &[String]) -> usize {
    candidates
        .iter()
        .filter(|path| !path.ends_with(DIR_SUFFIX))
        .count()
}

/// 按顶层目录统计新文件，取最多的 [`TOP_DIRS_SHOWN`] 个，写成 `dir/（N 个）` 的列表。
pub(super) fn top_dirs(candidates: &[String]) -> String {
    let mut counts: std::collections::HashMap<&str, usize> = Default::default();
    for path in candidates.iter().filter(|p| !p.ends_with(DIR_SUFFIX)) {
        let top = match path.split_once(DIR_SUFFIX) {
            Some((dir, _)) => dir,
            None => ROOT_FILES_LABEL,
        };
        *counts.entry(top).or_default() += 1;
    }
    let mut ranked: Vec<(&str, usize)> = counts.into_iter().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    ranked
        .into_iter()
        .take(TOP_DIRS_SHOWN)
        .map(|(dir, n)| format!("{dir}/（{n} 个）"))
        .collect::<Vec<_>>()
        .join("、")
}

/// 套过排除规则后新文件仍超过 [`MAX_NEW_FILES`]：返回 `shadow_too_large`，带实际个数和文件最多的目录。
pub(super) fn check_size(candidates: &[String]) -> Result<(), WorktreeError> {
    let count = new_file_count(candidates);
    if count <= MAX_NEW_FILES {
        return Ok(());
    }
    Err(WorktreeError::new(
        ERROR_SHADOW_TOO_LARGE,
        format!(
            "项目里有 {count} 个新文件要进快照（上限 {MAX_NEW_FILES}），多半是依赖或产物目录没排除。文件最多的目录：{}。请用户在设置 → Agent → 影子仓库排除规则里补上",
            top_dirs(candidates)
        ),
    ))
}

/// 新发现与改过的文件里要自动排除的：嵌套仓库，以及超过大小上限的文件（第二项单独返回）。
pub(super) fn auto_excludes(project: &Path, candidates: Vec<String>) -> (Vec<String>, Vec<String>) {
    let mut auto = Vec::new();
    let mut large = Vec::new();
    for path in candidates {
        if path.ends_with(DIR_SUFFIX) {
            auto.push(path);
            continue;
        }
        let size = std::fs::metadata(project.join(&path)).map_or(0, |m| m.len());
        if size > MAX_FILE_BYTES {
            large.push(path.clone());
            auto.push(path);
        }
    }
    (auto, large)
}
