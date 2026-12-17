//! Skill TypeScript 用的 tsx 入口查找（经 `runtime_bin.rs` 以 `#[path]` 挂成 `runtime_bin::tsx`，
//! `super` 是 `runtime_bin`）。
//!
//! tsx 和它的依赖（esbuild、对应平台的 `@esbuild/<平台>`、get-tsconfig、resolve-pkg-maps）在构建期
//! 按 `src-tauri/resources/skill-runtime/package-lock.json` 钉死版本装好，经 `bundle.resources`
//! 打进安装目录的 `skill-runtime/node_modules/`，随 resources 一起签名；运行期不现装任何东西。
//!
//! 查找顺序（先命中先用）：
//! 1. 随包：安装目录里的那份；`tauri dev` 时 tauri 也会把同一份资源拷到 target 下；
//! 2. 源码树里构建期预装的 `src-tauri/resources/skill-runtime`（只有开发机上有）；
//! 3. 仓库根 `node_modules`（开发态最后的后备，版本跟着根目录的 devDependencies 走）。
//!
//! 命中 2、3 说明随包的那份缺失，记一条 warn（每个进程只记一次，不随每次跑脚本刷屏）。
//! 三处都没有时返回随包路径，由调用方按「缺 tsx」处理（`resource_check` 报缺失、
//! `skill_script` 拒绝运行）。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// tsx CLI 相对一个 npm 前缀目录的路径段。
const TSX_CLI_SEGMENTS: [&str; 4] = ["node_modules", "tsx", "dist", "cli.mjs"];
/// 源码树里预装副本相对 `CARGO_MANIFEST_DIR` 的目录。
const SOURCE_RESOURCES_DIR: &str = "resources";
/// 仓库根相对 `CARGO_MANIFEST_DIR` 的路径。
const REPO_ROOT_FROM_MANIFEST: &str = "..";
const LOG_TARGET: &str = "runtime_bin";

/// 本进程是否已经为「回落到源码树」记过 warn。
static FALLBACK_WARNED: AtomicBool = AtomicBool::new(false);

/// 一次查找的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum TsxPick {
    /// 随包的那份存在。
    Bundled(PathBuf),
    /// 随包缺失，用了开发态后备。
    Fallback(PathBuf),
    /// 哪里都没有；携带随包路径，供调用方报缺失。
    Missing(PathBuf),
}

/// `<prefix>/node_modules/tsx/dist/cli.mjs`。
pub(super) fn tsx_cli_under(prefix: &Path) -> PathBuf {
    TSX_CLI_SEGMENTS
        .iter()
        .fold(prefix.to_path_buf(), |path, segment| path.join(segment))
}

/// 开发态后备，按优先级：源码树里预装的 skill-runtime、仓库根 node_modules。
fn development_candidates() -> [PathBuf; 2] {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    [
        tsx_cli_under(
            &manifest
                .join(SOURCE_RESOURCES_DIR)
                .join(super::DIR_SKILL_RUNTIME),
        ),
        tsx_cli_under(&manifest.join(REPO_ROOT_FROM_MANIFEST)),
    ]
}

/// 纯查找：随包存在就用随包，否则取第一个存在的后备，都没有时为 `Missing`。
pub(super) fn pick(
    bundled: &Path,
    fallbacks: &[PathBuf],
    exists: impl Fn(&Path) -> bool,
) -> TsxPick {
    if exists(bundled) {
        return TsxPick::Bundled(bundled.to_path_buf());
    }
    fallbacks
        .iter()
        .find(|candidate| exists(candidate.as_path()))
        .map(|candidate| TsxPick::Fallback(candidate.clone()))
        .unwrap_or_else(|| TsxPick::Missing(bundled.to_path_buf()))
}

/// 按上面的顺序解析 tsx 入口；`bundled` 是随包路径（`runtime_bin::tsx_entry`）。
pub(super) fn resolve(bundled: &Path) -> PathBuf {
    match pick(bundled, &development_candidates(), Path::is_file) {
        TsxPick::Bundled(path) | TsxPick::Missing(path) => path,
        TsxPick::Fallback(path) => {
            if !FALLBACK_WARNED.swap(true, Ordering::Relaxed) {
                tracing::warn!(
                    target: LOG_TARGET,
                    bundled = %bundled.display(),
                    fallback = %path.display(),
                    "bundled tsx not found; using development fallback"
                );
            }
            // 后备路径带 `..`，规整成绝对路径再交给 node；
            // 去掉 verbatim 前缀，理由见 `strip_verbatim_prefix`。
            let canonical = path.canonicalize().unwrap_or(path);
            super::strip_verbatim_prefix(canonical)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn existing(paths: &[&PathBuf]) -> impl Fn(&Path) -> bool {
        let set: HashSet<PathBuf> = paths.iter().map(|p| (*p).clone()).collect();
        move |p: &Path| set.contains(p)
    }

    fn layout() -> (PathBuf, [PathBuf; 2]) {
        let bundled =
            tsx_cli_under(&PathBuf::from("install").join(super::super::DIR_SKILL_RUNTIME));
        let fallbacks = [
            tsx_cli_under(&PathBuf::from("src-tree").join("skill-runtime")),
            tsx_cli_under(&PathBuf::from("repo")),
        ];
        (bundled, fallbacks)
    }

    #[test]
    fn bundled_wins_even_when_fallbacks_exist() {
        let (bundled, fallbacks) = layout();
        let exists = existing(&[&bundled, &fallbacks[0], &fallbacks[1]]);
        assert_eq!(
            pick(&bundled, &fallbacks, exists),
            TsxPick::Bundled(bundled.clone())
        );
    }

    #[test]
    fn missing_bundle_falls_back_in_order() {
        let (bundled, fallbacks) = layout();
        let both = existing(&[&fallbacks[0], &fallbacks[1]]);
        assert_eq!(
            pick(&bundled, &fallbacks, both),
            TsxPick::Fallback(fallbacks[0].clone())
        );
        let repo_only = existing(&[&fallbacks[1]]);
        assert_eq!(
            pick(&bundled, &fallbacks, repo_only),
            TsxPick::Fallback(fallbacks[1].clone())
        );
    }

    #[test]
    fn nothing_found_reports_bundled_path() {
        let (bundled, fallbacks) = layout();
        assert_eq!(
            pick(&bundled, &fallbacks, existing(&[])),
            TsxPick::Missing(bundled.clone())
        );
    }

    /// `skill_script::runtime` 取入口的第 4 级祖先当 runtime 根（cli.mjs → dist → tsx →
    /// node_modules → skill-runtime），布局改了这里先红。
    #[test]
    fn bundled_entry_layout_keeps_runtime_root_four_levels_up() {
        let resource = PathBuf::from("res");
        let entry = super::super::tsx_entry(&resource);
        assert!(entry.ends_with(Path::new("node_modules/tsx/dist/cli.mjs")));
        assert_eq!(
            entry.ancestors().nth(4),
            Some(resource.join(super::super::DIR_SKILL_RUNTIME).as_path())
        );
    }

    #[test]
    fn resolve_prefers_bundled_file_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let entry = super::super::tsx_entry(dir.path());
        std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
        std::fs::write(&entry, b"x").unwrap();
        assert_eq!(super::super::resolve_tsx_entry(dir.path()), entry);
    }
}
