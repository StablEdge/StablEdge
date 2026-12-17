//! [`super`]（`chrome_locate`）查找逻辑的单测：全部用假的 `PATH`、假的可执行判断和假的
//! 版本输出，不碰磁盘、不起进程，各平台都能跑。

use super::*;
use crate::agent_browser::AgentBrowserError;
use std::ffi::OsString;

pub(super) const CHROME: &str = "Google Chrome";
pub(super) const CHROMIUM: &str = "Chromium";

/// 两项的最低主版本一样，取第一项的。
pub(super) fn min_major() -> u32 {
    CANDIDATES[0].min_major
}

/// 各平台上都是绝对路径的假目录；查找逻辑不碰磁盘，目录不需要真的存在。
pub(super) fn dir(name: &str) -> PathBuf {
    std::env::temp_dir().join("chrome-locate-test").join(name)
}

fn path_of(dirs: &[PathBuf]) -> OsString {
    std::env::join_paths(dirs).expect("test dirs contain no path separator")
}

pub(super) fn locate(
    dirs: &[PathBuf],
    existing: &[PathBuf],
    version: &dyn Fn(&Path) -> Option<String>,
) -> ChromeLookup {
    locate_with(&UNSUPPORTED_PACKAGINGS, dirs, existing, version)
}

/// 同 [`locate`]，不支持的打包方式另给（按路径认的用例要换成各平台都绝对的假目录）。
pub(super) fn locate_with(
    packagings: &[UnsupportedPackaging],
    dirs: &[PathBuf],
    existing: &[PathBuf],
    version: &dyn Fn(&Path) -> Option<String>,
) -> ChromeLookup {
    let path = path_of(dirs);
    locate_in(
        &CANDIDATES,
        packagings,
        Some(path.as_os_str()),
        &|candidate| existing.iter().any(|p| p == candidate),
        version,
    )
}

pub(super) fn found(browser: &'static str, exe: PathBuf, major_version: u32) -> ChromeLookup {
    ChromeLookup::Found(ChromeInstall {
        browser,
        exe,
        major_version,
    })
}

#[test]
fn parses_the_output_seen_on_ubuntu() {
    // 笔记本上 `google-chrome --version` 的原样输出，末尾带一个空格。
    assert_eq!(
        parse_major(CHROME, "Google Chrome 157.0.8103.78 \n"),
        Some(157)
    );
    assert_eq!(
        parse_major(CHROME, "Google Chrome 158.0.8200.1 beta"),
        Some(158)
    );
}

#[test]
fn rejects_other_browsers_and_malformed_versions() {
    for output in [
        "Chromium 157.0.8103.78 snap",
        "Microsoft Edge 157.0.3900.10 ",
        "Google ChromeFoo 157.0.8103.78",
        "Google Chrome",
        "Google Chrome 157.0.8103",
        "Google Chrome 157.x.8103.78",
        "Google Chrome 157.0.8103.78.1",
        "",
    ] {
        assert_eq!(parse_major(CHROME, output), None, "{output:?}");
    }
    for output in ["Google Chrome 157.0.8103.78", "ChromiumX 131.0.1.2"] {
        assert_eq!(parse_major(CHROMIUM, output), None, "{output:?}");
    }
}

#[test]
fn prefers_the_stable_command_and_keeps_the_launcher_path() {
    let bin = dir("bin");
    let stable = bin.join("google-chrome-stable");
    let plain = bin.join("google-chrome");
    let result = locate(&[bin], &[stable.clone(), plain], &|_| {
        Some("Google Chrome 157.0.8103.78 ".to_owned())
    });
    assert_eq!(result, found(CHROME, stable, 157));
}

#[test]
fn earlier_path_entries_win() {
    let first = dir("first");
    let second = dir("second");
    let hit = first.join("google-chrome");
    let later = second.join("google-chrome");
    let result = locate(&[first, second], &[hit.clone(), later], &|_| {
        Some("Google Chrome 130.0.1.2".to_owned())
    });
    assert!(matches!(result, ChromeLookup::Found(install) if install.exe == hit));
}

#[test]
fn nothing_on_path_is_not_installed() {
    let bin = dir("bin");
    assert_eq!(
        locate(&[bin], &[], &|_| panic!("no candidate to ask")),
        ChromeLookup::NotInstalled
    );
    assert_eq!(
        locate_in(
            &CANDIDATES,
            &UNSUPPORTED_PACKAGINGS,
            None,
            &|_| true,
            &|_| panic!("no PATH, nothing to ask")
        ),
        ChromeLookup::NotInstalled
    );
}

#[test]
fn a_same_named_command_that_is_not_google_chrome_is_not_installed() {
    let bin = dir("bin");
    let exe = bin.join("google-chrome");
    for answer in [Some("Chromium 157.0.8103.78".to_owned()), None] {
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
fn below_the_minimum_is_too_old() {
    let bin = dir("bin");
    let exe = bin.join("google-chrome-stable");
    let old = min_major() - 1;
    assert_eq!(
        locate(&[bin], std::slice::from_ref(&exe), &|_| Some(format!(
            "Google Chrome {old}.0.1.2"
        ))),
        ChromeLookup::TooOld {
            browser: CHROME,
            exe,
            major_version: old,
            min_major: min_major(),
        }
    );
}

#[test]
fn an_old_stable_does_not_hide_a_new_enough_second_candidate() {
    let bin = dir("bin");
    let stable = bin.join("google-chrome-stable");
    let plain = bin.join("google-chrome");
    let old = min_major() - 1;
    let result = locate(&[bin], &[stable.clone(), plain.clone()], &|exe| {
        let major = if exe == stable { old } else { min_major() };
        Some(format!("Google Chrome {major}.0.1.2"))
    });
    assert_eq!(result, found(CHROME, plain, min_major()));
}

/// 用户在 `~/bin` 这类靠前的目录里放了同名脚本：它不是 Google Chrome，不能挡住后面真的那个。
#[test]
fn a_same_named_impostor_earlier_on_path_does_not_hide_the_real_one() {
    let home_bin = dir("home-bin");
    let usr_bin = dir("usr-bin");
    let impostor = home_bin.join("google-chrome-stable");
    let real = usr_bin.join("google-chrome-stable");
    for impostor_says in [Some("Chromium 157.0.8103.78".to_owned()), None] {
        let result = locate(
            &[home_bin.clone(), usr_bin.clone()],
            &[impostor.clone(), real.clone()],
            &|exe| {
                if exe == impostor {
                    impostor_says.clone()
                } else {
                    Some("Google Chrome 157.0.8103.78 ".to_owned())
                }
            },
        );
        assert_eq!(result, found(CHROME, real.clone(), 157));
    }
}

/// 同一个命令名：靠前的太旧、靠后的够新，用靠后的；全都太旧时报靠前的那个。
#[test]
fn an_old_copy_earlier_on_path_does_not_hide_a_new_enough_one() {
    let first = dir("first");
    let second = dir("second");
    let old_exe = first.join("google-chrome");
    let new_exe = second.join("google-chrome");
    let old = min_major() - 1;
    let dirs = [first, second];
    let existing = [old_exe.clone(), new_exe.clone()];
    let result = locate(&dirs, &existing, &|exe| {
        let major = if exe == old_exe { old } else { min_major() };
        Some(format!("Google Chrome {major}.0.1.2"))
    });
    assert!(matches!(result, ChromeLookup::Found(install) if install.exe == new_exe));
    let all_old = locate(&dirs, &existing, &|_| {
        Some(format!("Google Chrome {old}.0.1.2"))
    });
    assert_eq!(
        all_old,
        ChromeLookup::TooOld {
            browser: CHROME,
            exe: old_exe,
            major_version: old,
            min_major: min_major(),
        }
    );
}

/// `PATH` 里同一个目录写了两遍：同一个文件只问一次版本。
#[test]
fn a_directory_listed_twice_is_asked_once() {
    let bin = dir("bin");
    let exe = bin.join("google-chrome");
    let asked = std::cell::Cell::new(0);
    let result = locate(&[bin.clone(), bin], &[exe], &|_| {
        asked.set(asked.get() + 1);
        None
    });
    assert_eq!(result, ChromeLookup::NotInstalled);
    assert_eq!(asked.get(), 1);
}

#[test]
fn relative_path_entries_are_skipped() {
    let relative = PathBuf::from("bin");
    let path = path_of(&[relative]);
    assert_eq!(
        locate_in(
            &CANDIDATES,
            &UNSUPPORTED_PACKAGINGS,
            Some(path.as_os_str()),
            &|_| true,
            &|_| panic!("relative dirs are never probed")
        ),
        ChromeLookup::NotInstalled
    );
}

/// 失败时的工具错误原文（`Unsupported` 会被网关原样透传给模型）。
fn refusal(lookup: ChromeLookup) -> String {
    match exe_from_lookup(lookup) {
        Err(AgentBrowserError::Unsupported(message)) => message,
        other => panic!("expected an Unsupported error, got {other:?}"),
    }
}

#[test]
fn a_missing_browser_is_a_tagged_error_that_names_both_and_says_what_to_do() {
    let message = refusal(ChromeLookup::NotInstalled);
    assert!(message.starts_with("[AGENT_BROWSER_CHROME_NOT_INSTALLED] "));
    for expected in [
        "安装 Google Chrome",
        "Chromium",
        "不需要重启应用",
        "fetch_page",
    ] {
        assert!(message.contains(expected), "{expected} missing: {message}");
    }
}

#[test]
fn an_old_browser_is_a_tagged_error_with_its_name_both_versions_and_no_path() {
    let exe = dir("bin").join("chromium");
    let old = min_major() - 1;
    let message = refusal(ChromeLookup::TooOld {
        browser: CHROMIUM,
        exe: exe.clone(),
        major_version: old,
        min_major: min_major(),
    });
    assert!(message.starts_with("[AGENT_BROWSER_CHROME_TOO_OLD] "));
    assert!(message.contains(&old.to_string()));
    assert!(message.contains(&min_major().to_string()));
    assert!(message.contains("升级 Chromium"));
    // 本机路径只进日志，不写进给模型的话里。
    assert!(!message.contains(&exe.display().to_string()));
}
