//! `locate.rs` 的单测（从 `locate.rs` 拆出，守行数基线）。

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
const NEW_NAMES: BinNames = BinNames {
    plain: "new",
    triple: "new-triple",
};
const OLD_NAMES: BinNames = BinNames {
    plain: "old",
    triple: "old-triple",
};

/// 按机器安装的 exe 目录；回退三级已越过安装根，对应用户可写的盘符根。
fn installed_exe_dir() -> PathBuf {
    PathBuf::from(PROGRAM_FILES).join(APP_DIR)
}

/// 当前构建优先级最高的名字组（Linux 上是正式包新名字）。
fn primary_names() -> BinNames {
    bin_names::current_names(&bin_names::SIDECAR)[0]
}

fn manifest_dir() -> PathBuf {
    PathBuf::from(REPO).join(SRC_TAURI)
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
    let stale_frozen = exe_dir.join(primary_names().plain);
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
    let frozen = exe_dir.join(primary_names().plain);
    let source = manifest_source();
    let picked = select_sidecar_path(&exe_dir, None, RELEASE, |p| p == source || p == frozen);
    assert_eq!(picked, Ok(SidecarLocation::Frozen(frozen)));
}

#[test]
fn frozen_prefers_plain_name_then_triple() {
    let exe_dir = custom_target_exe_dir();
    let names = primary_names();
    let triple = exe_dir.join(names.triple);
    let picked = select_sidecar_path(&exe_dir, Some(&manifest_dir()), DEBUG, |p| p == triple);
    assert_eq!(picked, Ok(SidecarLocation::Frozen(triple)));

    let plain = exe_dir.join(names.plain);
    let both = [plain.clone(), exe_dir.join(names.triple)];
    let picked = select_sidecar_path(&exe_dir, Some(&manifest_dir()), DEBUG, |p| {
        both.iter().any(|b| b == p)
    });
    assert_eq!(picked, Ok(SidecarLocation::Frozen(plain)));
}

/// 冻结包名跟随形态：其他形态换了名，否则会被另一形态的安装器按映像名误杀。
/// Windows / macOS 用 `product` 的词干；Linux 正式包名字带包名前缀（`bin_names` 里另有对照单测）。
#[test]
fn frozen_names_follow_flavor_stem() {
    let names = primary_names();
    if cfg!(target_os = "linux") {
        assert!(names.plain.starts_with(bin_names::LINUX_PACKAGE_NAME));
    } else {
        let (plain, triple) =
            crate::product::bundled_binary_names(crate::product::SIDECAR_BIN_STEM);
        assert_eq!(
            (names.plain, names.triple),
            (plain.as_str(), triple.as_str())
        );
    }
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
    let frozen = exe_dir.join(primary_names().plain);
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
    let frozen = exe_dir.join(primary_names().plain);
    let picked = select_sidecar_path(&exe_dir, None, DEBUG, |p| p == rel || p == frozen);
    assert_eq!(picked, Ok(SidecarLocation::Source(rel)));
}

#[test]
fn frozen_candidates_walk_every_directory_per_name_set_in_order() {
    let exe_dir = installed_exe_dir();
    let walked = frozen_candidates_with(&exe_dir, &[NEW_NAMES, OLD_NAMES]);
    let (new_set, old_set) = walked.split_at(walked.len() / 2);
    assert_eq!(new_set, frozen_candidates_with(&exe_dir, &[NEW_NAMES]));
    assert_eq!(old_set, frozen_candidates_with(&exe_dir, &[OLD_NAMES]));
    assert_eq!(new_set[0], exe_dir.join(NEW_NAMES.plain));
}
