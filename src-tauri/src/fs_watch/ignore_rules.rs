//! 监听事件的忽略判定：项目根的 `.gitignore` + `.git/info/exclude`，再加固定目录。
//!
//! 被忽略的目录**里面**的变化一律丢弃（构建、装依赖时每秒上万个事件）；被忽略的条目
//! **本身**出现或消失仍要刷新它的父目录，因为文件树照样列出 `node_modules`、`*.log`。
//! 只读根目录这一层规则：嵌套 `.gitignore` 的命中只会多推几次刷新，不影响正确性。
//!
//! 例外：**只因 `.gitignore` 规则**被忽略的目录（`dist/`、`build/` 等产物目录）里，已有文件的
//! 内容修改仍要报给前端（只进 `changed_files`），见 [`IgnoreRules::in_rule_ignored_dir`]；
//! 路径上只要有固定目录（`.git`、`node_modules`、`target*`、应用私有目录 `.stabledge*` / `.sd*`、
//! 常见依赖 / 缓存目录 `.venv` / `__pycache__` / `.cache` 等、工作树 `wt-*`）就照旧整条丢弃：
//! 应用私有目录就算被 `.gitignore` 写进去，里面的日志追加也不再出批。
//! `dist/`、`build/` 没有 `.gitignore` 也按规则忽略对待（见 [`BUILD_OUTPUT_DIRS`]）。

use std::path::{Component, Path, PathBuf};

use ignore::gitignore::{Gitignore, GitignoreBuilder};

use super::constants::{
    APP_PRIVATE_DIRS, ATOMIC_WRITE_TEMP_PREFIX, BUILD_OUTPUT_DIRS, COMMON_FIXED_IGNORED_DIRS,
    FIXED_IGNORED_DIRS, FIXED_IGNORED_DIR_PREFIX, GITIGNORE_FILE, GIT_INFO_EXCLUDE, LOG_TARGET,
    WORKTREE_DIR_PREFIX,
};

/// 一条路径变化该怎么处理。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// 不在根下，或位于被忽略的目录里：丢弃。
    Drop,
    /// 条目本身被忽略：只在增删改名时刷新父目录，内容变化不报。
    StructureOnly,
    /// 正常处理。
    Track,
}

pub struct IgnoreRules {
    root: PathBuf,
    gitignore: Option<Gitignore>,
}

/// 祖先目录里命中的忽略来源；固定目录优先于规则。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AncestorHit {
    None,
    Rules,
    Fixed,
}

/// 固定忽略的目录名：`.git`、`node_modules`、应用私有目录、`target*`、常见依赖 / 缓存目录、`wt-*`。
pub fn is_fixed_ignored_dir(name: &str) -> bool {
    is_fixed_ignored_name(name)
        || COMMON_FIXED_IGNORED_DIRS.contains(&name)
        || name.starts_with(FIXED_IGNORED_DIR_PREFIX)
        || name.starts_with(WORKTREE_DIR_PREFIX)
}

/// 构建产物目录（`dist`、`build`）：与 `.gitignore` 规则命中同等对待，不算固定目录。
fn is_build_output_dir(rel: &Path) -> bool {
    rel.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| BUILD_OUTPUT_DIRS.contains(&name))
}

/// 只看名字（不论文件还是目录）就算固定忽略的条目：`.git`、`node_modules`、应用私有目录。
fn is_fixed_ignored_name(name: &str) -> bool {
    FIXED_IGNORED_DIRS.contains(&name) || APP_PRIVATE_DIRS.contains(&name)
}

/// 宿主原子写的临时文件（`.~stabledge-*`）：瞬时存在，不上报给前端。
pub fn is_atomic_write_temp(name: &str) -> bool {
    name.starts_with(ATOMIC_WRITE_TEMP_PREFIX)
}

impl IgnoreRules {
    /// 读根目录的忽略规则；文件不存在或写错都只记日志，退回只用固定目录。
    pub fn load(root: &Path) -> Self {
        let mut builder = GitignoreBuilder::new(root);
        let mut sources = 0usize;
        for file in rule_files(root) {
            if !file.is_file() {
                continue;
            }
            if let Some(error) = builder.add(&file) {
                tracing::warn!(target: LOG_TARGET, "忽略规则有误，跳过出错的行: {error}");
            }
            sources += 1;
        }
        let gitignore = if sources == 0 {
            None
        } else {
            match builder.build() {
                Ok(built) => Some(built),
                Err(error) => {
                    tracing::warn!(target: LOG_TARGET, "忽略规则构建失败，只用固定目录: {error}");
                    None
                }
            }
        };
        Self {
            root: root.to_path_buf(),
            gitignore,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// 这条路径是不是忽略规则文件本身（它变了要重新加载规则）。
    pub fn is_rule_file(&self, path: &Path) -> bool {
        rule_files(&self.root).iter().any(|file| file == path)
    }

    pub fn classify(&self, path: &Path) -> Verdict {
        let Some((rel, parts)) = self.rel_parts(path) else {
            return Verdict::Drop;
        };
        let Some((leaf, ancestors)) = parts.split_last() else {
            // 根自身的事件（属性变化等）不改变任何目录的子项。
            return Verdict::StructureOnly;
        };
        if is_atomic_write_temp(leaf) {
            return Verdict::Drop;
        }
        if self.ancestor_hit(ancestors) != AncestorHit::None {
            return Verdict::Drop;
        }
        let is_dir = path.is_dir();
        // `.git` 在工作树里可能是文件（gitdir 指针），按名字直接算忽略；`target*` 只认目录。
        if is_fixed_ignored_name(leaf) || (is_dir && is_fixed_ignored_dir(leaf)) {
            return Verdict::StructureOnly;
        }
        if self.matches(rel, is_dir) {
            return Verdict::StructureOnly;
        }
        Verdict::Track
    }

    /// 路径落在**只因 `.gitignore` 规则**被忽略的目录里（祖先没有固定目录，自身也不叫 `.git`）。
    /// [`Self::classify`] 对它仍返回 [`Verdict::Drop`]；调用方据此只把内容修改记进变更文件列表。
    pub fn in_rule_ignored_dir(&self, path: &Path) -> bool {
        let Some((_, parts)) = self.rel_parts(path) else {
            return false;
        };
        let Some((leaf, ancestors)) = parts.split_last() else {
            return false;
        };
        !is_fixed_ignored_name(leaf) && self.ancestor_hit(ancestors) == AncestorHit::Rules
    }

    /// 相对根的路径与它的各级名字；不在根下返回 `None`。
    fn rel_parts<'a>(&self, path: &'a Path) -> Option<(&'a Path, Vec<&'a str>)> {
        let rel = path.strip_prefix(&self.root).ok()?;
        let parts = rel
            .components()
            .filter_map(|component| match component {
                Component::Normal(part) => part.to_str(),
                _ => None,
            })
            .collect();
        Some((rel, parts))
    }

    /// 逐级看祖先目录：任一级是固定目录即 `Fixed`；否则任一级命中规则即 `Rules`。
    fn ancestor_hit(&self, ancestors: &[&str]) -> AncestorHit {
        let mut prefix = PathBuf::new();
        let mut hit = AncestorHit::None;
        for dir in ancestors {
            if is_fixed_ignored_dir(dir) {
                return AncestorHit::Fixed;
            }
            prefix.push(dir);
            if hit == AncestorHit::None && self.matches(&prefix, true) {
                hit = AncestorHit::Rules;
            }
        }
        hit
    }

    /// 规则级忽略：根目录的 `.gitignore` / `exclude`，再加隐含的构建产物目录。
    fn matches(&self, rel: &Path, is_dir: bool) -> bool {
        if is_dir && is_build_output_dir(rel) {
            return true;
        }
        self.gitignore
            .as_ref()
            .is_some_and(|rules| rules.matched(rel, is_dir).is_ignore())
    }
}

fn rule_files(root: &Path) -> [PathBuf; 2] {
    let exclude = GIT_INFO_EXCLUDE
        .iter()
        .fold(root.to_path_buf(), |path, part| path.join(part));
    [root.join(GITIGNORE_FILE), exclude]
}
