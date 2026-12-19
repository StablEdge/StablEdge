//! macOS：按系统版本在两个内置「电脑控制」变体之间二选一（保护清单 §38、§39）。
//!
//! 电脑控制（plugin_id `com.stabledge.pc-control`）在 .app 里有两个资源目录：
//! - `builtin-plugins/com.stabledge.pc-control`：macOS 14 版，pc-host 以 macOS 14 为部署目标
//!   （ScreenCaptureKit 截图），只在 Darwin ≥ 23 同步；
//! - `builtin-plugins/com.stabledge.pc-control.macos12`：macOS 12 版（同一 worker / Skill，pc-host 以
//!   macOS 12 为部署目标、CoreGraphics 截图），只在 Darwin < 23（macOS 12 / 13）同步。
//!
//! 两者清单的 plugin_id 相同，12 版 version 是同一基础版本加 `-macos12` 预发布后缀（如 `1.0.4-macos12`），
//! semver 上低于 14 版 `1.0.4`：用户从 13 升到 14 后下次启动同步 14 版，`needs_install` 判为升级、自动换装；
//! 反过来不会降级。版本读不到时按 14 处理（同步 14 版、跳过 12 版），保证 macOS 14+ 行为与以前一致。
//!
//! 只在 `cfg(target_os = "macos")` 下编译；Windows 的内置插件同步路径不经过这里。

use std::path::Path;

/// 内置电脑控制 macOS 14 版的资源目录名（= 插件 id）。
const PC_CONTROL_DIR: &str = "com.stabledge.pc-control";

/// 内置电脑控制 macOS 12 版的资源目录名（清单里的插件 id 仍是 `com.stabledge.pc-control`）。
const PC_CONTROL_MACOS12_DIR: &str = "com.stabledge.pc-control.macos12";

/// 14 版 pc-host 需要的最低 Darwin 主版本（macOS 14 = Darwin 23），与
/// `scripts/build-pc-control-macos.mjs` 里 14 版变体的 `minMacos: "14.0"` 同值。
const MIN_DARWIN_FOR_PC_CONTROL: u32 = 23;

/// 资源目录名在给定 Darwin 主版本上是否允许同步。
///
/// 版本读不到时按 macOS 14 处理：`kern.osrelease` 实际不会读失败，这样能保证 macOS 14+ 行为与以前一致；
/// 真在旧系统上读不到，代价也只是 14 版插件启用后 Worker 起不来，不影响主体功能。
pub(super) fn builtin_allowed(plugin_dir_name: &str, darwin_major: Option<u32>) -> bool {
    let modern = darwin_major.is_none_or(|major| major >= MIN_DARWIN_FOR_PC_CONTROL);
    match plugin_dir_name {
        PC_CONTROL_DIR => modern,
        PC_CONTROL_MACOS12_DIR => !modern,
        _ => true,
    }
}

/// `sync` 遍历到 `source` 时调用：需要跳过就记一条日志并返回 `true`。
pub(super) fn skip(source: &Path) -> bool {
    let Some(name) = source.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let darwin_major = crate::macos_version::darwin_major();
    if builtin_allowed(name, darwin_major) {
        return false;
    }
    if name == PC_CONTROL_MACOS12_DIR {
        tracing::debug!(
            plugin_dir = name,
            darwin_major = ?darwin_major,
            "builtin plugin skipped: macOS 12 variant is only for macOS 12 / 13"
        );
    } else {
        tracing::info!(
            plugin_dir = name,
            darwin_major = ?darwin_major,
            "builtin plugin skipped: requires macOS 14 (Darwin 23) or later; the macOS 12 variant is used instead"
        );
    }
    true
}

#[cfg(test)]
mod tests {
    use super::super::tests::{bundled_source, copy_dir, Fixture, PC_CONTROL};
    use super::super::{sync, sync_one, RESOURCE_DIR};
    use super::*;
    use crate::plugin::registry::STATUS_ENABLED;

    /// macOS 12 版清单（仓库里 12 版目录只有 plugin.json，payload 与 14 版共用源文件）。
    fn macos12_manifest() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../plugin")
            .join(PC_CONTROL_MACOS12_DIR)
            .join(crate::plugin::layout::MANIFEST_FILE)
    }

    /// 按 tauri.macos.conf.json 的映射拼出 .app 里 12 版目录的样子：14 版 payload + 12 版清单。
    fn macos12_source(into: &Path) {
        copy_dir(&bundled_source(), into);
        std::fs::copy(
            macos12_manifest(),
            into.join(crate::plugin::layout::MANIFEST_FILE),
        )
        .unwrap();
    }

    fn installed_version(fixture: &Fixture) -> String {
        fixture.registry.get(PC_CONTROL).unwrap().unwrap().version
    }

    #[test]
    fn macos14_variant_requires_macos_14() {
        // macOS 12 = Darwin 21、13 = 22：跳过。
        assert!(!builtin_allowed(PC_CONTROL_DIR, Some(21)));
        assert!(!builtin_allowed(PC_CONTROL_DIR, Some(22)));
        // macOS 14 = Darwin 23 及以上：照常同步。
        assert!(builtin_allowed(PC_CONTROL_DIR, Some(23)));
        assert!(builtin_allowed(PC_CONTROL_DIR, Some(25)));
        // 读不到版本：放行（保持 14+ 行为不变）。
        assert!(builtin_allowed(PC_CONTROL_DIR, None));
    }

    #[test]
    fn macos12_variant_only_below_macos_14() {
        assert!(builtin_allowed(PC_CONTROL_MACOS12_DIR, Some(21)));
        assert!(builtin_allowed(PC_CONTROL_MACOS12_DIR, Some(22)));
        assert!(!builtin_allowed(PC_CONTROL_MACOS12_DIR, Some(23)));
        assert!(!builtin_allowed(PC_CONTROL_MACOS12_DIR, Some(25)));
        // 读不到版本按 14 处理：不同步 12 版。
        assert!(!builtin_allowed(PC_CONTROL_MACOS12_DIR, None));
    }

    #[test]
    fn exactly_one_variant_per_os() {
        for major in std::iter::once(None).chain((20..=25).map(Some)) {
            let n = [PC_CONTROL_DIR, PC_CONTROL_MACOS12_DIR]
                .iter()
                .filter(|dir| builtin_allowed(dir, major))
                .count();
            assert_eq!(n, 1, "darwin {major:?}");
        }
    }

    #[test]
    fn other_builtin_plugins_are_not_gated() {
        for major in [None, Some(21), Some(23)] {
            assert!(builtin_allowed("com.stabledge.other", major));
            assert!(builtin_allowed("com.stabledge.pc-control.extra", major));
            assert!(builtin_allowed("com.stabledge.pc-control.macos", major));
        }
    }

    #[test]
    fn version_parse_feeds_the_gate() {
        let major = crate::macos_version::parse_darwin_major("22.6.0");
        assert!(!builtin_allowed(PC_CONTROL_DIR, major));
        assert!(builtin_allowed(PC_CONTROL_MACOS12_DIR, major));
        let major = crate::macos_version::parse_darwin_major("23.0.0");
        assert!(builtin_allowed(PC_CONTROL_DIR, major));
        assert!(!builtin_allowed(PC_CONTROL_MACOS12_DIR, major));
    }

    #[test]
    fn skip_reads_the_directory_name() {
        // 本机测试环境是 macOS 14+（14 版 pc-host 本身就要求 14）：同步 14 版、跳过 12 版。
        let root = Path::new("/tmp/builtin-plugins");
        if crate::macos_version::darwin_major().is_some_and(|v| v >= MIN_DARWIN_FOR_PC_CONTROL) {
            assert!(!skip(&root.join(PC_CONTROL_DIR)));
            assert!(skip(&root.join(PC_CONTROL_MACOS12_DIR)));
        }
        assert!(!skip(&root.join("com.stabledge.other")));
    }

    #[test]
    fn sync_on_macos_14_installs_only_the_macos14_variant() {
        if !crate::macos_version::darwin_major().is_some_and(|v| v >= MIN_DARWIN_FOR_PC_CONTROL) {
            return;
        }
        let fixture = Fixture::new();
        let resources = tempfile::tempdir().unwrap();
        let dir = resources.path().join(RESOURCE_DIR);
        copy_dir(&bundled_source(), &dir.join(PC_CONTROL_DIR));
        macos12_source(&dir.join(PC_CONTROL_MACOS12_DIR));
        assert_eq!(sync(resources.path(), &fixture.roots()), vec![PC_CONTROL]);
        assert!(!installed_version(&fixture).contains("-macos12"));
        assert!(sync(resources.path(), &fixture.roots()).is_empty());
    }

    #[test]
    fn macos12_variant_is_replaced_by_macos14_after_os_upgrade() {
        let fixture = Fixture::new();
        let v12 = tempfile::tempdir().unwrap();
        macos12_source(v12.path());

        // macOS 12 / 13：装 12 版，用户启用。
        assert_eq!(
            sync_one(v12.path(), &fixture.roots()).unwrap().as_deref(),
            Some(PC_CONTROL)
        );
        let v12_version = installed_version(&fixture);
        assert!(v12_version.ends_with("-macos12"), "{v12_version}");
        fixture
            .registry
            .set_status(PC_CONTROL, STATUS_ENABLED)
            .unwrap();
        assert_eq!(sync_one(v12.path(), &fixture.roots()).unwrap(), None);

        // 系统升到 14：同一基础版本的 14 版更高，换装；清单除版本外一致，不算扩权，保持启用。
        assert_eq!(
            sync_one(&bundled_source(), &fixture.roots())
                .unwrap()
                .as_deref(),
            Some(PC_CONTROL)
        );
        let v14_version = installed_version(&fixture);
        assert_eq!(format!("{v14_version}-macos12"), v12_version);
        let record = fixture.registry.get(PC_CONTROL).unwrap().unwrap();
        assert_eq!(record.status, STATUS_ENABLED);

        // 14 版装好后不会被 12 版降级。
        assert_eq!(sync_one(v12.path(), &fixture.roots()).unwrap(), None);
        assert_eq!(installed_version(&fixture), v14_version);
    }
}
