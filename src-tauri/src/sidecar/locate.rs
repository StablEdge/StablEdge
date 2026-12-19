//! sidecar 路径选择纯函数（可注入 `exe_dir` / `manifest_dir` / 存在性判定）。
//!
//! 查找顺序：
//!
//! 1. 源码 sidecar（`python/app/main.py`），**仅当 `allow_source` 为 true（debug 构建）**：
//!    - 先用编译期 `CARGO_MANIFEST_DIR`（`<repo>/src-tauri`）回退一级定位，
//!      不依赖 target 目录位置，自定义 `CARGO_TARGET_DIR` 时同样命中；
//!    - 再按 `current_exe` 目录回退三级（默认 `<repo>/src-tauri/target/<profile>/`）。
//! 2. 冻结包（PyInstaller 产物）：plain 名 → 三元组后缀名 → `binaries/` 子目录。
//!    名字取自 [`super::bin_names`]；Linux 有新旧两组时逐组走完上述目录，新名字在前。
//!
//! release 构建只用冻结包，未命中时报错列表也只含冻结包候选：按机器安装到
//! `C:\Program Files\StablEdge` 时 exe 回退三级是 `C:\`，普通用户可在那里放
//! `python\app\main.py`，若仍查源码就成了跨用户代码执行入口。是否允许由调用方
//! 显式传入（`binary.rs` 用 `cfg!(debug_assertions)`），本文件不读 cfg，便于测试注入。

use std::path::{Path, PathBuf};

use super::bin_names::{self, BinNames};

const PARENT_DIR: &str = "..";
const PYTHON_DIR: &str = "python";
const PYTHON_APP_DIR: &str = "app";
const PYTHON_ENTRY: &str = "main.py";
const BINARIES_DIR: &str = "binaries";

/// `CARGO_MANIFEST_DIR` 是 `<repo>/src-tauri`，回退一级到仓库根。
const MANIFEST_DIR_TO_REPO_ROOT_DEPTH: usize = 1;
/// 默认 target 布局下 exe 在 `<repo>/src-tauri/target/<profile>/`，回退三级到仓库根。
const EXE_DIR_TO_REPO_ROOT_DEPTH: usize = 3;

/// 选中的 sidecar 来源。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum SidecarLocation {
    /// 源码入口 `python/app/main.py`，由 Python 解释器执行。
    Source(PathBuf),
    /// 冻结的 PyInstaller 可执行文件，可能不是当前源码。
    Frozen(PathBuf),
}

fn ascend(base: &Path, depth: usize) -> PathBuf {
    let mut path = base.to_path_buf();
    for _ in 0..depth {
        path.push(PARENT_DIR);
    }
    path
}

fn source_entry_under(repo_root: &Path) -> PathBuf {
    repo_root
        .join(PYTHON_DIR)
        .join(PYTHON_APP_DIR)
        .join(PYTHON_ENTRY)
}

/// 源码 sidecar 候选（按优先级）。`allow_source` 为 false（release）时为空；
/// `manifest_dir` 为 `None` 时只用 exe 相对路径。
pub(super) fn source_candidates(
    exe_dir: &Path,
    manifest_dir: Option<&Path>,
    allow_source: bool,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if !allow_source {
        return candidates;
    }
    if let Some(manifest) = manifest_dir {
        candidates.push(source_entry_under(&ascend(
            manifest,
            MANIFEST_DIR_TO_REPO_ROOT_DEPTH,
        )));
    }
    candidates.push(source_entry_under(&ascend(
        exe_dir,
        EXE_DIR_TO_REPO_ROOT_DEPTH,
    )));
    candidates
}

/// 冻结包候选：Tauri 安装时剥掉三元组 → plain 名优先，再三元组名与 `binaries/`。
pub(crate) fn frozen_candidates(exe_dir: &Path) -> Vec<PathBuf> {
    frozen_candidates_with(exe_dir, &bin_names::current_names(&bin_names::SIDECAR))
}

/// [`frozen_candidates`] 的可注入版本：名字组按优先级传入，组内目录顺序不变。
fn frozen_candidates_with(exe_dir: &Path, name_sets: &[BinNames]) -> Vec<PathBuf> {
    name_sets
        .iter()
        .flat_map(|names| {
            [
                exe_dir.join(names.plain),
                exe_dir.join(names.triple),
                exe_dir.join(BINARIES_DIR).join(names.triple),
                exe_dir
                    .join(PARENT_DIR)
                    .join(BINARIES_DIR)
                    .join(names.triple),
            ]
        })
        .collect()
}

/// 按优先级选出 sidecar；全部未命中时返回已搜索的候选列表。
/// `allow_source` 为 false 时不查源码，只查冻结包。
pub(super) fn select_sidecar_path(
    exe_dir: &Path,
    manifest_dir: Option<&Path>,
    allow_source: bool,
    exists: impl Fn(&Path) -> bool,
) -> Result<SidecarLocation, Vec<PathBuf>> {
    let sources = source_candidates(exe_dir, manifest_dir, allow_source);
    if let Some(hit) = sources.iter().find(|p| exists(p)) {
        return Ok(SidecarLocation::Source(hit.clone()));
    }
    let frozen = frozen_candidates(exe_dir);
    if let Some(hit) = frozen.iter().find(|p| exists(p)) {
        return Ok(SidecarLocation::Frozen(hit.clone()));
    }
    Err(sources.into_iter().chain(frozen).collect())
}

#[cfg(test)]
#[path = "locate_tests.rs"]
mod tests;
