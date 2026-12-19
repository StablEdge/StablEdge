//! [`super`]（`chrome_locate`）里「没有 Google Chrome 时用 Chromium」这部分的单测，假数据与
//! [`super::tests`] 共用，同样不碰磁盘、不起进程。

use super::tests::{dir, found, locate, min_major, CHROME, CHROMIUM};
use super::*;

/// 配置表本身：Google Chrome 排在 Chromium 前面，命令名和前缀不写错。
#[test]
fn the_table_prefers_google_chrome_then_chromium() {
    let names: Vec<_> = CANDIDATES.iter().map(|c| c.name).collect();
    assert_eq!(names, [CHROME, CHROMIUM]);
    assert_eq!(
        CANDIDATES[0].commands,
        ["google-chrome-stable", "google-chrome"]
    );
    assert_eq!(CANDIDATES[1].commands, ["chromium", "chromium-browser"]);
    for candidate in CANDIDATES {
        assert_eq!(candidate.version_prefix, candidate.name);
    }
}

#[test]
fn parses_chromium_builds_from_several_distributions() {
    for output in [
        "Chromium 131.0.6778.85 built on Debian GNU/Linux 12 (bookworm)\n",
        "Chromium 131.0.6778.85 Fedora Project",
        "Chromium 131.0.6778.85 snap",
        "Chromium 131.0.6778.85 Arch Linux",
    ] {
        assert_eq!(parse_major(CHROMIUM, output), Some(131), "{output:?}");
    }
}

/// 两个都装了：用 Google Chrome，Chromium 连版本都不问。
#[test]
fn google_chrome_wins_over_chromium() {
    let bin = dir("bin");
    let chrome = bin.join("google-chrome");
    let chromium = bin.join("chromium");
    let result = locate(&[bin], &[chrome.clone(), chromium.clone()], &|exe| {
        assert_ne!(exe, chromium.as_path(), "chromium must not be asked");
        Some("Google Chrome 157.0.8103.78".to_owned())
    });
    assert_eq!(result, found(CHROME, chrome, 157));
}

/// 只装了 Chromium：Debian 的 `chromium`、Fedora 的 `chromium-browser` 都认。
#[test]
fn chromium_is_used_when_google_chrome_is_missing() {
    let bin = dir("bin");
    for command in ["chromium", "chromium-browser"] {
        let exe = bin.join(command);
        let result = locate(
            std::slice::from_ref(&bin),
            std::slice::from_ref(&exe),
            &|_| Some("Chromium 131.0.6778.85 Fedora Project".to_owned()),
        );
        assert_eq!(result, found(CHROMIUM, exe, 131), "{command}");
    }
}

/// Google Chrome 太旧、Chromium 够新：用 Chromium。
#[test]
fn an_old_google_chrome_does_not_hide_a_new_enough_chromium() {
    let bin = dir("bin");
    let chrome = bin.join("google-chrome-stable");
    let chromium = bin.join("chromium");
    let old = min_major() - 1;
    let result = locate(&[bin], &[chrome.clone(), chromium.clone()], &|exe| {
        Some(if exe == chrome {
            format!("Google Chrome {old}.0.1.2")
        } else {
            format!("Chromium {}.0.1.2", min_major())
        })
    });
    assert_eq!(result, found(CHROMIUM, chromium, min_major()));
}

/// 叫 `chromium` 的命令其实是别的东西（比如提示去装 snap 的过渡脚本，非零退出）：不算装了。
#[test]
fn a_chromium_command_that_does_not_answer_is_not_installed() {
    let bin = dir("bin");
    let exe = bin.join("chromium-browser");
    for answer in [Some("Google Chrome 157.0.8103.78".to_owned()), None] {
        assert_eq!(
            locate(
                std::slice::from_ref(&bin),
                std::slice::from_ref(&exe),
                &|_| answer.clone(),
            ),
            ChromeLookup::NotInstalled
        );
    }
}

#[test]
fn a_found_browser_yields_its_launcher_path() {
    let exe = dir("bin").join("chromium");
    let lookup = found(CHROMIUM, exe.clone(), min_major());
    assert_eq!(exe_from_lookup(lookup).expect("found"), exe);
}
