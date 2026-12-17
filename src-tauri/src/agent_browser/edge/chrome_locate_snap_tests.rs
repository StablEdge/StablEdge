//! [`super`]（`chrome_locate`）里「认出 snap 版就跳过、最后给专门提示」这部分的单测，假数据与
//! [`super::tests`] 共用，同样不碰磁盘、不起进程。

use super::tests::{dir, found, locate, locate_with, min_major, CHROME, CHROMIUM};
use super::*;
use crate::agent_browser::AgentBrowserError;

const SNAP_OUTPUT: &str = "Chromium 131.0.6778.85 snap\n";

/// 真表里那一项，只把路径前缀换成各平台上都是绝对路径的假目录。
fn snap_rooted_at(root: &Path) -> UnsupportedPackaging {
    let root: &'static str = Box::leak(root.to_string_lossy().into_owned().into_boxed_str());
    UnsupportedPackaging {
        path_prefixes: Box::leak(vec![root].into_boxed_slice()),
        ..UNSUPPORTED_PACKAGINGS[0]
    }
}

fn snap_lookup(
    browser: &'static str,
    exe: PathBuf,
    packaging: UnsupportedPackaging,
) -> ChromeLookup {
    ChromeLookup::UnsupportedPackaging {
        browser,
        exe,
        packaging,
    }
}

/// 配置表本身：snap 按 `/snap` 目录和版本输出里的 `snap` 认，建议改装 Google Chrome。
#[test]
fn the_snap_entry_is_configured() {
    let [snap] = UNSUPPORTED_PACKAGINGS;
    assert_eq!(snap.name, "snap");
    assert_eq!(snap.path_prefixes, ["/snap"]);
    assert_eq!(snap.version_markers, ["snap"]);
    assert_eq!(snap.advice_browser, CHROME);
    // 按路径分段比：`/snapshots` 不算在 `/snap` 下。
    assert!(Path::new("/snap/bin/chromium").starts_with(snap.path_prefixes[0]));
    assert!(!Path::new("/snapshots/bin/chromium").starts_with(snap.path_prefixes[0]));
}

/// `/snap/bin/chromium`：看路径就知道，不问版本。
#[test]
fn a_chromium_under_the_snap_directory_is_recognised_without_asking() {
    let snap_root = dir("snap");
    let snap_bin = snap_root.join("bin");
    let exe = snap_bin.join("chromium");
    let snap = snap_rooted_at(&snap_root);
    let result = locate_with(&[snap], &[snap_bin], std::slice::from_ref(&exe), &|_| {
        panic!("a snap path is never asked for its version")
    });
    assert_eq!(result, snap_lookup(CHROMIUM, exe, snap));
}

/// 系统目录里转调 snap 的 `chromium-browser`：靠版本输出里的 `snap` 认。
#[test]
fn a_wrapper_that_reports_snap_is_recognised() {
    let bin = dir("usr-bin");
    let exe = bin.join("chromium-browser");
    for output in [SNAP_OUTPUT, "Chromium 131.0.6778.85 SNAP"] {
        let result = locate(
            std::slice::from_ref(&bin),
            std::slice::from_ref(&exe),
            &|_| Some(output.to_owned()),
        );
        assert_eq!(
            result,
            snap_lookup(CHROMIUM, exe.clone(), UNSUPPORTED_PACKAGINGS[0]),
            "{output:?}"
        );
    }
}

/// 只认整词：`snapshot` 之类不算。
#[test]
fn a_word_that_only_contains_the_marker_is_not_snap() {
    let bin = dir("bin");
    let exe = bin.join("chromium");
    let result = locate(&[bin], std::slice::from_ref(&exe), &|_| {
        Some("Chromium 131.0.6778.85 snapshot build".to_owned())
    });
    assert_eq!(result, found(CHROMIUM, exe, 131));
}

/// 有 Google Chrome 时 snap 版 Chromium 不影响。
#[test]
fn google_chrome_is_used_even_with_a_snap_chromium() {
    let bin = dir("bin");
    let chrome = bin.join("google-chrome");
    let chromium = bin.join("chromium");
    let result = locate(&[bin], &[chrome.clone(), chromium], &|exe| {
        Some(if exe == chrome {
            "Google Chrome 157.0.8103.78".to_owned()
        } else {
            SNAP_OUTPUT.to_owned()
        })
    });
    assert_eq!(result, found(CHROME, chrome, 157));
}

/// snap 版不挡 `PATH` 里另一份能用的 Chromium。
#[test]
fn a_snap_chromium_does_not_hide_a_usable_one() {
    let snap_bin = dir("snap-bin");
    let usr_bin = dir("usr-bin");
    let snap_exe = snap_bin.join("chromium");
    let real = usr_bin.join("chromium");
    let result = locate(
        &[snap_bin, usr_bin],
        &[snap_exe.clone(), real.clone()],
        &|exe| {
            Some(if exe == snap_exe {
                SNAP_OUTPUT.to_owned()
            } else {
                "Chromium 131.0.6778.85 built on Debian".to_owned()
            })
        },
    );
    assert_eq!(result, found(CHROMIUM, real, 131));
}

/// Google Chrome 太旧、Chromium 是 snap 版：报先遇到的那个（升级 Google Chrome）。
#[test]
fn an_old_google_chrome_is_reported_before_a_snap_chromium() {
    let bin = dir("bin");
    let chrome = bin.join("google-chrome-stable");
    let chromium = bin.join("chromium-browser");
    let old = min_major() - 1;
    let result = locate(&[bin], &[chrome.clone(), chromium], &|exe| {
        Some(if exe == chrome {
            format!("Google Chrome {old}.0.1.2")
        } else {
            SNAP_OUTPUT.to_owned()
        })
    });
    assert!(
        matches!(result, ChromeLookup::TooOld { browser: CHROME, ref exe, .. } if *exe == chrome),
        "{result:?}"
    );
}

#[test]
fn a_snap_browser_is_a_tagged_error_that_says_to_install_google_chrome() {
    let exe = dir("snap").join("bin").join("chromium");
    let message = match exe_from_lookup(snap_lookup(
        CHROMIUM,
        exe.clone(),
        UNSUPPORTED_PACKAGINGS[0],
    )) {
        Err(AgentBrowserError::Unsupported(message)) => message,
        other => panic!("expected an Unsupported error, got {other:?}"),
    };
    assert!(message.starts_with("[AGENT_BROWSER_CHROME_PACKAGING_UNSUPPORTED] "));
    for expected in [
        "Chromium 是 snap 版",
        "安装 Google Chrome",
        "不需要重启应用",
        "fetch_page",
    ] {
        assert!(message.contains(expected), "{expected} missing: {message}");
    }
    assert!(!message.contains(&exe.display().to_string()));
}
