//! 包装模板、变量名防注入、主机授权 / 白名单与 shell 识别。

use super::constants as c;
use super::wrap::{self, RemoteShell};
use super::*;
use crate::security::secret_env::{inject, SecretValue};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};

const SECRET: &str = "sk-remote-secret-value";
const TARGET: &str = "deploy@example.invalid:22";
const PROFILE: &str = "profile-1";

fn secret(name: &str, value: &str) -> SecretValue {
    SecretValue {
        name: name.to_owned(),
        value: value.to_owned(),
    }
}

fn names(list: &[&str]) -> Vec<String> {
    list.iter().map(|name| (*name).to_owned()).collect()
}

#[test]
fn exec_command_never_contains_values_names_or_command() {
    let plan = wrap::build(
        RemoteShell::Posix,
        &[secret("API_KEY", SECRET)],
        "/srv/app",
        "deploy --token $API_KEY",
    );
    for shell in [RemoteShell::Posix, RemoteShell::PowerShell] {
        let exec = wrap::exec_command(shell);
        assert!(!exec.contains(SECRET));
        assert!(!exec.contains("API_KEY"));
        assert!(!exec.contains("deploy"));
        assert!(!exec.contains("/srv/app"));
    }
    assert!(!format!("{plan:?}").contains(SECRET), "Debug 不打印 stdin");
}

#[test]
fn posix_exec_is_one_single_quoted_sh_argument() {
    let exec = wrap::exec_command(RemoteShell::Posix);
    let body = exec
        .strip_prefix("sh -c '")
        .and_then(|rest| rest.strip_suffix('\''))
        .expect("sh -c '<script>'");
    assert!(!body.contains('\''), "脚本内不能有单引号");
    assert!(
        !body.contains('\\'),
        "脚本内不能有反斜杠（csh 系登录 shell）"
    );
    assert!(!body.contains('\n'));
    assert!(!body.contains('!'), "csh 历史替换");
    assert!(!body.contains('@'), "占位符都已替换");
    assert!(body.contains(&format!("exit {}", c::WRAP_FAILED_EXIT)));
    assert!(body.contains(&format!("exit {}", c::CWD_FAILED_EXIT)));
}

#[test]
fn posix_script_reads_validates_and_exports_before_exec() {
    let script = wrap::POSIX_SCRIPT;
    let read = script.find("read -r l").expect("reads stdin");
    let validate = script.find("invalid name").expect("validates names");
    let export = script.find("export").expect("exports");
    let cd = script.find("cd \"$w\"").expect("enters cwd");
    let exec = script.find("exec ").expect("execs");
    assert!(read < validate && validate < export && export < cd && cd < exec);
    assert_eq!(script.matches("exec ").count(), 1);
    assert!(script.trim_end().ends_with("-c \"$c\""), "exec 是最后一步");
}

#[test]
fn powershell_script_reads_validates_and_sets_before_invoke() {
    let script = wrap::POWERSHELL_SCRIPT;
    let read = script.find("ReadLine()").expect("reads stdin");
    let validate = script
        .find("-cnotmatch '^[A-Z_][A-Z0-9_]*$'")
        .expect("validates");
    let set = script.find("SetEnvironmentVariable").expect("sets env");
    let invoke = script.find("Invoke-Expression").expect("invokes");
    assert!(read < validate && validate < set && set < invoke);
    let exec = wrap::exec_command(RemoteShell::PowerShell);
    assert!(exec.starts_with("powershell "));
    let encoded = exec
        .split("FromBase64String('")
        .nth(1)
        .and_then(|rest| rest.split('\'').next())
        .expect("base64 script");
    let decoded = String::from_utf8(BASE64.decode(encoded).unwrap()).unwrap();
    assert!(decoded.contains(&format!("exit {}", c::WRAP_FAILED_EXIT)));
    assert!(!decoded.contains("@WRAP_FAIL@"));
}

#[test]
fn stdin_payload_base64_encodes_values_cwd_and_command() {
    let tricky = "a'b\"c $(id)\nnext";
    let stdin = wrap::stdin_payload(&[secret("API_KEY", tricky)], "/srv/my app", "echo 中文");
    let text = String::from_utf8(stdin).unwrap();
    let lines: Vec<&str> = text.split('\n').collect();
    assert_eq!(lines[0], format!("API_KEY={}", BASE64.encode(tricky)));
    assert_eq!(lines[1], "");
    assert_eq!(lines[2], BASE64.encode("/srv/my app"));
    assert_eq!(lines[3], BASE64.encode("echo 中文"));
    assert!(!text.contains(tricky));
    assert!(text.ends_with('\n'));
}

#[test]
fn remote_names_reject_injection_and_shell_control_variables() {
    for bad in [
        "A;rm -rf",
        "A=B",
        "a",
        "1A",
        "PATH",
        "IFS",
        "BASH_ENV",
        "LD_PRELOAD",
        "SHELL",
    ] {
        assert!(check_remote_name(bad).is_err(), "{bad}");
    }
    assert!(check_remote_name("DEPLOY_TOKEN").is_ok());
}

#[test]
fn ungranted_host_is_rejected_before_any_value_is_read() {
    let dir = tempfile::tempdir().unwrap();
    let error = authorize(dir.path(), PROFILE, TARGET, &names(&["API_KEY"])).unwrap_err();
    let error = error.to_string();
    assert!(error.contains(c::HOST_NOT_GRANTED), "{error}");
    assert!(error.contains(&format!("{}{PROFILE}", c::PROFILE_ID_TAG)));
    assert!(error.contains(&format!("{}{TARGET}", c::HOST_TAG)));
}

#[test]
fn names_outside_allowlist_reject_the_whole_command() {
    let dir = tempfile::tempdir().unwrap();
    hosts::grant(dir.path(), PROFILE, TARGET, &names(&["API_KEY"])).unwrap();
    assert!(authorize(dir.path(), PROFILE, TARGET, &names(&["API_KEY"])).is_ok());
    let error = authorize(dir.path(), PROFILE, TARGET, &names(&["API_KEY", "OTHER"]))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains(c::NOT_ALLOWED) && error.contains("OTHER"),
        "{error}"
    );
    assert!(!error.contains("API_KEY,"), "只列出不在白名单的变量");
}

#[test]
fn forge_tokens_are_never_sent_to_remote_hosts() {
    let dir = tempfile::tempdir().unwrap();
    let error = authorize(dir.path(), PROFILE, TARGET, &names(&["GH_TOKEN"]))
        .unwrap_err()
        .to_string();
    assert!(error.contains(c::NOT_ALLOWED), "{error}");
}

#[test]
fn grant_is_bound_to_the_connection_target() {
    let dir = tempfile::tempdir().unwrap();
    hosts::grant(dir.path(), PROFILE, TARGET, &names(&["API_KEY"])).unwrap();
    let moved = "deploy@other.invalid:22";
    let error = authorize(dir.path(), PROFILE, moved, &names(&["API_KEY"]))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains(c::HOST_NOT_GRANTED),
        "profile 改指向别的主机后须重新授权"
    );
    let regrant = hosts::grant(dir.path(), PROFILE, moved, &names(&["NEW_KEY"])).unwrap();
    assert_eq!(
        regrant.allowed,
        names(&["NEW_KEY"]),
        "旧白名单不随 profile 搬走"
    );
}

#[test]
fn allowlist_can_be_replaced_and_host_revoked() {
    let dir = tempfile::tempdir().unwrap();
    assert!(hosts::set_allowed(dir.path(), PROFILE, &names(&["A"])).is_err());
    hosts::grant(dir.path(), PROFILE, TARGET, &names(&["B", "A", "A"])).unwrap();
    assert_eq!(
        hosts::read(dir.path()).unwrap()[0].allowed,
        names(&["A", "B"])
    );
    let updated = hosts::set_allowed(dir.path(), PROFILE, &names(&["C"])).unwrap();
    assert_eq!(updated.allowed, names(&["C"]));
    assert!(hosts::set_allowed(dir.path(), PROFILE, &names(&["bad name"])).is_err());
    assert!(hosts::revoke(dir.path(), PROFILE).unwrap());
    assert!(!hosts::revoke(dir.path(), PROFILE).unwrap());
    assert!(hosts::read(dir.path()).unwrap().is_empty());
}

#[test]
fn persistent_mode_still_rejects_secret_env_with_original_code() {
    let names = names(&["API_KEY"]);
    let error = inject::check_mode(&names, true, false)
        .unwrap_err()
        .to_string();
    assert!(error.contains("SECRET_ENV_LOCAL_ONESHOT_ONLY"), "{error}");
    assert!(inject::check_mode(&names, true, true).is_ok());
}

#[test]
fn shell_detection_maps_uname_and_probe_output() {
    assert_eq!(shell_for_uname("Linux"), Some(RemoteShell::Posix));
    assert_eq!(shell_for_uname("Darwin\n"), Some(RemoteShell::Posix));
    assert_eq!(shell_for_uname("FreeBSD"), Some(RemoteShell::Posix));
    assert_eq!(
        shell_for_uname("MINGW64_NT-10.0"),
        Some(RemoteShell::PowerShell)
    );
    assert_eq!(shell_for_uname("unknown"), None);
    assert_eq!(shell_for_uname(""), None);
    assert!(is_powershell_probe(b"Win32NT\r\n", 0));
    assert!(!is_powershell_probe(b"Win32NT\r\n", 1));
    assert!(!is_powershell_probe(b"'powershell' is not recognized", 0));
}
