//! sidecar 路径选择纯函数（可注入 `exe_dir` / `manifest_dir` / 存在性判定）。
//!
//! 查找顺序：
//!
//! 1. 源码 sidecar（`python/app/main.py`），**仅当 `allow_source` 为 true（debug 构建）**：
//!    - 先用编译期 `CARGO_MANIFEST_DIR`（`<repo>/src-tauri`）回退一级定位，
//!      不依赖 target 目录位置，自定义 `CARGO_TARGET_DIR` 时同样命中；
//!    - 再按 `current_exe` 目录回退三级（默认 `<repo>/src-tauri/target/<profile>/`）。
//! 2. 冻结包（PyInstaller 产物）：plain 名 → 三元组后缀名 → `binaries/` 子目录。
//!
//! release 构建只用冻结包，未命中时报错列表也只含冻结包候选：按机器安装到
//! `C:\Program Files\StablEdge` 时 exe 回退三级是 `C:\`，普通用户可在那里放
//! `python\app\main.py`，若仍查源码就成了跨用户代码执行入口。是否允许由调用方
//! 显式传入（`binary.rs` 用 `cfg!(debug_assertions)`），本文件不读 cfg，便于测试注入。

use std::path::{Path, PathBuf};

const PARENT_DIR: &str = "..";
const PYTHON_DIR: &str = "python";
const PYTHON_APP_DIR: &str = "app";
const PYTHON_ENTRY: &str = "main.py";
const BINARIES_DIR: &str = "binaries";

/// `CARGO_MANIFEST_DIR` 是 `<repo>/src-tauri`，回退一级到仓库根。
const MANIFEST_DIR_TO_REPO_ROOT_DEPTH: usize = 1;
/// 默认 target 布局下 exe 在 `<repo>/src-tauri/target/<profile>/`，回退三级到仓库根。
const EXE_DIR_TO_REPO_ROOT_DEPTH: usize = 3;

/// 冻结包的两种落盘名 `(plain, 带三元组)`：程序名主干按构建形态取自
/// [`crate::product::SIDECAR_BIN_STEM`]，其他形态换了主干，避免被另一形态的安装器按映像名误杀。
fn frozen_exe_names() -> (String, String) {
    crate::product::bundled_binary_names(crate::product::SIDECAR_BIN_STEM)
}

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
pub(super) fn frozen_candidates(exe_dir: &Path) -> Vec<PathBuf> {
    let (plain, triple) = frozen_exe_names();
    vec![
        exe_dir.join(&plain),
        exe_dir.join(&triple),
        exe_dir.join(BINARIES_DIR).join(&triple),
        exe_dir.join(PARENT_DIR).join(BINARIES_DIR).join(&triple),
    ]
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
mod tests {
    use super::*;

    const REPO: &str = "repo";
    const SRC_TAURI: &str = "src-tauri";
    const CUSTOM_TARGET: &str = "se-conv-target";
    const DEBUG_PROFILE: &str = "debug";
    const DEFAULT_TARGET: &str = "target";
    const PROGRAM_FILES: &str = "Program Files";
    const APP_DIR: &str = "StablEdge";
    const DEBUG: bool = true;
    const RELEASE: bool = false;

    /// 按机器安装的 exe 目录；回退三级已越过安装根，对应用户可写的盘符根。
    fn installed_exe_dir() -> PathBuf {
        PathBuf::from(PROGRAM_FILES).join(APP_DIR)
    }

    fn manifest_dir() -> PathBuf {
        PathBuf::from(REPO).join(SRC_TAURI)
    }

    fn plain_name() -> String {
        frozen_exe_names().0
    }

    fn triple_name() -> String {
        frozen_exe_names().1
    }

    fn custom_target_exe_dir() -> PathBuf {
        PathBuf::from(CUSTOM_TARGET).join(DEBUG_PROFILE)
    }

    fn default_target_exe_dir() -> PathBuf {
        manifest_dir().join(DEFAULT_TARGET).join(DEBUG_PROFILE)
    }

    fn manifest_source() -> PathBuf {
        manifest_dir()
            .join(PARENT_DIR)
            .join(PYTHON_DIR)
            .join(PYTHON_APP_DIR)
            .join(PYTHON_ENTRY)
    }

    fn exe_relative_source(exe_dir: &Path) -> PathBuf {
        exe_dir
            .join(PARENT_DIR)
            .join(PARENT_DIR)
            .join(PARENT_DIR)
            .join(PYTHON_DIR)
            .join(PYTHON_APP_DIR)
            .join(PYTHON_ENTRY)
    }

    #[test]
    fn custom_target_dir_still_finds_source_via_manifest_dir() {
        let exe_dir = custom_target_exe_dir();
        let stale_frozen = exe_dir.join(plain_name());
        let source = manifest_source();
        let picked = select_sidecar_path(&exe_dir, Some(&manifest_dir()), DEBUG, |p| {
            p == source || p == stale_frozen
        });
        assert_eq!(picked, Ok(SidecarLocation::Source(manifest_source())));
    }

    #[test]
    fn manifest_source_wins_over_exe_relative_source() {
        let exe_dir = default_target_exe_dir();
        let both = [manifest_source(), exe_relative_source(&exe_dir)];
        let picked = select_sidecar_path(&exe_dir, Some(&manifest_dir()), DEBUG, |p| {
            both.iter().any(|b| b == p)
        });
        assert_eq!(picked, Ok(SidecarLocation::Source(manifest_source())));
    }

    #[test]
    fn falls_back_to_exe_relative_source_when_manifest_missing() {
        let exe_dir = default_target_exe_dir();
        let rel = exe_relative_source(&exe_dir);
        let picked = select_sidecar_path(&exe_dir, Some(&manifest_dir()), DEBUG, |p| p == rel);
        assert_eq!(picked, Ok(SidecarLocation::Source(rel)));
    }

    #[test]
    fn release_ignores_manifest_dir() {
        let exe_dir = custom_target_exe_dir();
        let frozen = exe_dir.join(plain_name());
        let source = manifest_source();
        let picked = select_sidecar_path(&exe_dir, None, RELEASE, |p| p == source || p == frozen);
        assert_eq!(picked, Ok(SidecarLocation::Frozen(frozen)));
    }

    #[test]
    fn frozen_prefers_plain_name_then_triple() {
        let exe_dir = custom_target_exe_dir();
        let triple = exe_dir.join(triple_name());
        let picked = select_sidecar_path(&exe_dir, Some(&manifest_dir()), DEBUG, |p| p == triple);
        assert_eq!(picked, Ok(SidecarLocation::Frozen(triple)));

        let plain = exe_dir.join(plain_name());
        let both = [plain.clone(), exe_dir.join(triple_name())];
        let picked = select_sidecar_path(&exe_dir, Some(&manifest_dir()), DEBUG, |p| {
            both.iter().any(|b| b == p)
        });
        assert_eq!(picked, Ok(SidecarLocation::Frozen(plain)));
    }

    /// 冻结包名跟随形态主干：其他形态换了名，否则会被另一形态的安装器按映像名误杀。
    #[test]
    fn frozen_names_follow_flavor_stem() {
        let (plain, triple) = frozen_exe_names();
        assert!(plain.starts_with(crate::product::SIDECAR_BIN_STEM));
        assert!(triple.starts_with(crate::product::SIDECAR_BIN_STEM));
    }

    #[test]
    fn nothing_found_reports_every_searched_candidate() {
        let exe_dir = custom_target_exe_dir();
        let searched = select_sidecar_path(&exe_dir, Some(&manifest_dir()), DEBUG, |_| false)
            .expect_err("nothing exists");
        let mut expected = source_candidates(&exe_dir, Some(&manifest_dir()), DEBUG);
        expected.extend(frozen_candidates(&exe_dir));
        assert_eq!(searched, expected);
        assert_eq!(searched[0], manifest_source());
    }

    #[test]
    fn release_prefers_frozen_over_exe_relative_source() {
        let exe_dir = installed_exe_dir();
        let planted = exe_relative_source(&exe_dir);
        let frozen = exe_dir.join(plain_name());
        let picked = select_sidecar_path(&exe_dir, None, RELEASE, |p| p == planted || p == frozen);
        assert_eq!(picked, Ok(SidecarLocation::Frozen(frozen)));
    }

    #[test]
    fn release_with_only_source_reports_frozen_candidates_only() {
        let exe_dir = installed_exe_dir();
        let planted = [exe_relative_source(&exe_dir), manifest_source()];
        let searched = select_sidecar_path(&exe_dir, Some(&manifest_dir()), RELEASE, |p| {
            planted.iter().any(|s| s == p)
        })
        .expect_err("release must not run source sidecar");
        assert_eq!(searched, frozen_candidates(&exe_dir));
        let lists_source = searched.iter().any(|p| p.ends_with(PYTHON_ENTRY));
        assert!(!lists_source);
        assert!(source_candidates(&exe_dir, Some(&manifest_dir()), RELEASE).is_empty());
    }

    #[test]
    fn debug_keeps_source_before_frozen() {
        let exe_dir = installed_exe_dir();
        let rel = exe_relative_source(&exe_dir);
        let frozen = exe_dir.join(plain_name());
        let picked = select_sidecar_path(&exe_dir, None, DEBUG, |p| p == rel || p == frozen);
        assert_eq!(picked, Ok(SidecarLocation::Source(rel)));
    }
}
