//! `storage_overview` 的分项统计：只遍历一次 `user_root`，按顶层条目归到分项，
//! 「其他」由宿主直接累计（不再由前端拿总量减分项，外置插件目录不会把它减成负数）。
//!
//! 插件数据目录（可能迁到 `user_root` 之外）和知识库各自单独遍历，主遍历跳过它们，不重复计。
//! 插件数据计入「应用数据」总量；知识库是用户的独立目录，不计入。

use std::path::{Path, PathBuf};

use crate::state::paths;
use crate::storage::db::USER_DB_FILE;

use super::overview_walk::{path_key, tally, Tally};

/// sidecar 写的图片载荷目录（`registry_compact.rs` 的 `user.image_payloads`）。
const IMAGE_PAYLOADS_DIR: &str = "image_payloads";
/// 顶层数据库文件及其 WAL / 共享内存 / 回滚日志。
const DB_SUFFIXES: &[&str] = &[".db", ".db-wal", ".db-shm", ".db-journal"];

/// 统计的输入路径。
pub(super) struct OverviewPaths {
    pub user_root: PathBuf,
    pub plugin_data: PathBuf,
    pub knowledge_base: PathBuf,
}

/// 分项结果（字节）。除 `knowledge_base` 外都在 `total` 内，且两两不相交、相加等于 `total`。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct Breakdown {
    pub total: u64,
    pub files: u64,
    pub conversations: u64,
    pub worktrees: u64,
    /// 沙箱里 git 目录的字节（主要是影子仓库，`worktrees` 的子集）。
    pub worktrees_git: u64,
    pub databases: u64,
    pub cache: u64,
    pub plugins: u64,
    pub ai_runtime: u64,
    pub other: u64,
    pub knowledge_base: u64,
    pub skipped: u64,
}

#[derive(Clone, Copy)]
enum Bucket {
    Conversations,
    Worktrees,
    Databases,
    Cache,
    Plugins,
    AiRuntime,
    Other,
}

fn is_database_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == USER_DB_FILE || DB_SUFFIXES.iter().any(|suffix| lower.ends_with(suffix))
}

fn bucket_of(name: &str, is_dir: bool) -> Bucket {
    if !is_dir {
        return if is_database_file(name) {
            Bucket::Databases
        } else {
            Bucket::Other
        };
    }
    match name {
        paths::CONVERSATIONS => Bucket::Conversations,
        paths::WORKTREES => Bucket::Worktrees,
        paths::CACHE | IMAGE_PAYLOADS_DIR => Bucket::Cache,
        paths::PLUGIN | paths::PLUGINDATA => Bucket::Plugins,
        _ => Bucket::Other,
    }
}

impl Breakdown {
    fn put(&mut self, bucket: Bucket, part: Tally) {
        let slot = match bucket {
            Bucket::Conversations => &mut self.conversations,
            Bucket::Worktrees => {
                self.worktrees_git += part.git_bytes;
                &mut self.worktrees
            }
            Bucket::Databases => &mut self.databases,
            Bucket::Cache => &mut self.cache,
            Bucket::Plugins => &mut self.plugins,
            Bucket::AiRuntime => &mut self.ai_runtime,
            Bucket::Other => &mut self.other,
        };
        *slot += part.bytes;
        self.total += part.bytes;
        self.files += part.files;
        self.skipped += part.skipped;
    }
}

/// 单独遍历的目录：不是 `user_root` 本身或它的上级时才单独统计（否则会把整个应用目录再算一遍）。
fn separate(dir: &Path, user_root: &Path) -> bool {
    let (dir_key, root_key) = (path_key(dir), path_key(user_root));
    let sep = if cfg!(windows) { '\\' } else { '/' };
    let ancestor = root_key == dir_key || root_key.starts_with(&format!("{dir_key}{sep}"));
    !ancestor
}

/// `runtime/` 下只有 `ai/` 算「AI 运行时」，其余归「其他」。
fn put_runtime(out: &mut Breakdown, dir: &Path, skip: &[String]) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        out.skipped += 1;
        return;
    };
    for entry in entries {
        let Ok(entry) = entry else {
            out.skipped += 1;
            continue;
        };
        let bucket = if entry.file_name() == paths::AI_RUNTIMES {
            Bucket::AiRuntime
        } else {
            Bucket::Other
        };
        out.put(bucket, tally(&entry.path(), skip));
    }
}

/// 阻塞 I/O：调用方放进 `spawn_blocking`。
pub(super) fn compute(input: &OverviewPaths) -> Breakdown {
    let mut out = Breakdown::default();
    let walk_plugin = separate(&input.plugin_data, &input.user_root);
    let walk_kb = separate(&input.knowledge_base, &input.user_root);
    let skip: Vec<String> = [
        walk_plugin.then(|| path_key(&input.plugin_data)),
        walk_kb.then(|| path_key(&input.knowledge_base)),
    ]
    .into_iter()
    .flatten()
    .collect();
    match std::fs::read_dir(&input.user_root) {
        Ok(entries) => {
            for entry in entries {
                let Ok(entry) = entry else {
                    out.skipped += 1;
                    continue;
                };
                let path = entry.path();
                let Ok(kind) = entry.file_type() else {
                    out.skipped += 1;
                    continue;
                };
                if kind.is_symlink() || skip.contains(&path_key(&path)) {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if kind.is_dir() && name == paths::RUNTIME {
                    put_runtime(&mut out, &path, &skip);
                    continue;
                }
                out.put(bucket_of(&name, kind.is_dir()), tally(&path, &skip));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => out.skipped += 1,
    }
    if walk_plugin {
        out.put(Bucket::Plugins, tally(&input.plugin_data, &[]));
    }
    if walk_kb {
        let kb = tally(&input.knowledge_base, &[]);
        out.knowledge_base = kb.bytes;
        out.skipped += kb.skipped;
    }
    out
}

#[cfg(test)]
#[path = "overview_tests.rs"]
mod tests;
