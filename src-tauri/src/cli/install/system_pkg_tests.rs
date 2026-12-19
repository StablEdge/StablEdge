//! 系统包管理器来源的数据和纯函数：两样程序都在才算有这个来源、命令的形状、包名规则、提权程序退出码
//! 和时限的说法、白名单与强制确认码对得上。走完整预览 / 安装流程的用例在 `system_tests.rs`。

use super::constants::{CLI_INSTALLER_ALLOWLIST, PACKAGE_MAX_LEN, RISK_NEEDS_ADMIN, SOURCE_SYSTEM};
use super::system_pkg::*;
use std::path::PathBuf;

/// 等授权的时限必须短于整次安装的时限；两个都是常量，编译时就核。
const _: () = assert!(SYSTEM_AUTH_TIMEOUT_SECS < SYSTEM_INSTALL_TIMEOUT_SECS);

fn touch(dir: &std::path::Path, program: &str) {
    std::fs::write(dir.join(program), b"x").expect("write");
}

fn dirs(list: &[&tempfile::TempDir]) -> Vec<PathBuf> {
    list.iter().map(|dir| dir.path().to_path_buf()).collect()
}

#[test]
fn detection_needs_both_the_elevator_and_a_known_installer() {
    let (first, second) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    assert_eq!(detect_in(&dirs(&[&first, &second])), None);
    touch(second.path(), SYSTEM_INSTALLERS[1].program);
    assert_eq!(detect_in(&dirs(&[&first, &second])), None, "no elevator");
    touch(first.path(), ELEVATOR_PROGRAM);
    let found = detect_in(&dirs(&[&first, &second])).expect("both present");
    assert_eq!(found.elevator, first.path().join(ELEVATOR_PROGRAM));
    assert_eq!(
        found.installer,
        second.path().join(SYSTEM_INSTALLERS[1].program)
    );
    assert_eq!(found.args_head, SYSTEM_INSTALLERS[1].args_head);
    // 表里靠前的安装器优先，和它在哪个目录无关；只有提权程序、没有安装器也不算。
    touch(second.path(), SYSTEM_INSTALLERS[0].program);
    let found = detect_in(&dirs(&[&first, &second])).expect("both present");
    assert_eq!(
        found.installer,
        second.path().join(SYSTEM_INSTALLERS[0].program)
    );
    assert_eq!(detect_in(&dirs(&[&first])), None, "no installer");
}

#[test]
fn command_is_installer_path_then_fixed_args_then_the_package() {
    for known in SYSTEM_INSTALLERS {
        let system = SystemPkg {
            elevator: PathBuf::from("/usr/bin").join(ELEVATOR_PROGRAM),
            installer: PathBuf::from("/usr/bin").join(known.program),
            args_head: known.args_head,
        };
        let built = args(&system, "ripgrep");
        assert_eq!(built[0], system.installer.display().to_string());
        assert_eq!(built[1..built.len() - 1], *known.args_head);
        assert_eq!(built.last().map(String::as_str), Some("ripgrep"));
        // 包名是最后一个参数，前面都是固定的：一次只装一个包。
        assert_eq!(built.len(), known.args_head.len() + 2);
    }
}

#[test]
fn package_names_are_one_plain_name() {
    for ok in [
        "ripgrep",
        "g++",
        "libstdc++6",
        "python3.12",
        "fd-find",
        "7zip",
        "ImageMagick",
        "perl-Foo_Bar",
        "jq",
        "R",
    ] {
        assert_eq!(package(ok).ok().as_deref(), Some(ok), "{ok}");
    }
    for bad in [
        "",
        "-",
        "-y",
        "--allow-unauthenticated",
        ".hidden",
        "+x",
        "_x",
        "vim-",
        "vim nano",
        "vim=2:9.1",
        "vim/stable",
        "vim:amd64",
        "./vim.deb",
        "vim.deb",
        "Vim.RPM",
        "/usr/bin/vim",
        "@development-tools",
        "~nvim",
        "?name(vim)",
        "vim*",
        "vim?",
        "[vn]im",
        "^vim",
        "vim$",
        "vim|nano",
        "vim;reboot",
        "vim\n",
        "https://x.test/a",
        "灵",
    ] {
        assert!(package(bad).is_err(), "{bad:?}");
    }
    assert!(package(&"a".repeat(PACKAGE_MAX_LEN)).is_ok());
    assert!(package(&"a".repeat(PACKAGE_MAX_LEN + 1)).is_err());
}

#[test]
fn elevator_exit_codes_and_time_limits_say_someone_must_be_at_the_computer() {
    for (code, reason) in ELEVATOR_EXIT_REASONS {
        let message = elevator_exit_message(*code).expect("known code");
        assert!(message.contains(*reason), "{message}");
        assert!(message.contains(NEEDS_PASSWORD_HINT), "{message}");
    }
    // 安装器自己的失败码不在表里。
    for installer_code in [1, 100] {
        assert_eq!(elevator_exit_message(installer_code), None);
    }
    let waited = not_authorized_message(SYSTEM_AUTH_TIMEOUT_SECS);
    assert!(waited.contains(NEEDS_PASSWORD_HINT) && waited.contains("300s"));
    let running = still_running_message(SYSTEM_INSTALL_TIMEOUT_SECS);
    assert!(running.contains("1800s") && running.contains("not stopped"));
}

/// 白名单里这个来源只认提权程序；`needs_admin` 与宿主审批核验的强制确认码同值。
#[test]
fn allowlist_and_forced_confirm_code_line_up() {
    let allowed = CLI_INSTALLER_ALLOWLIST
        .iter()
        .find(|(source, _)| *source == SOURCE_SYSTEM)
        .map(|(_, programs)| *programs);
    assert_eq!(allowed, Some(&[ELEVATOR_PROGRAM][..]));
    assert_eq!(
        RISK_NEEDS_ADMIN,
        crate::security::approval_ticket::decide::RISK_NEEDS_ADMIN
    );
    assert!(SYSTEM_RISKS.contains(&RISK_NEEDS_ADMIN));
    let mut programs: Vec<&str> = SYSTEM_INSTALLERS
        .iter()
        .map(|known| known.program)
        .collect();
    programs.sort_unstable();
    programs.dedup();
    assert_eq!(programs.len(), SYSTEM_INSTALLERS.len());
}
