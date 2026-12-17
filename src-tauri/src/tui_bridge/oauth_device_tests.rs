use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use serde_json::json;

use super::*;

const ENTRY: &str = "some-entry";

fn sample_run() -> RunYourself {
    let mut set = BTreeMap::new();
    set.insert("PATH".to_owned(), "/opt/bin".to_owned());
    RunYourself {
        program: "/opt/bin/tool".to_owned(),
        args: vec!["auth".to_owned(), "login".to_owned()],
        command_line: "/opt/bin/tool auth login".to_owned(),
        env: TerminalEnv {
            remove: vec!["NO_COLOR".to_owned()],
            set,
            cwd: PathBuf::from("/tmp"),
        },
    }
}

#[test]
fn login_requests_only_read_entry_id_and_step() {
    // 客户端塞进来的命令、环境一律不看：exec 只从目录条目生成。
    let params = json!({
        "entry_id": ENTRY,
        "argv": ["rm", "-rf", "/"],
        "program": "/bin/sh",
        "env": {"PATH": "/evil"},
        "cwd": "/",
    });
    let request = login_request(&params).unwrap();
    assert_eq!(
        request,
        LoginRequest {
            entry_id: ENTRY,
            setup: false
        }
    );
    let setup = json!({"entry_id": ENTRY, "step": "setup"});
    assert!(login_request(&setup).unwrap().setup);
    let wrong = json!({"entry_id": ENTRY, "step": "login"});
    assert_eq!(login_request(&wrong).unwrap_err().code, codes::BAD_REQUEST);
    assert_eq!(
        login_request(&json!({})).unwrap_err().code,
        codes::BAD_REQUEST
    );
}

#[test]
fn run_yourself_carries_the_exec_description() {
    let run = sample_run();
    let view = run_yourself_view(run.clone());
    let body = &view["run_yourself"];
    assert_eq!(body["program"], json!(run.program));
    assert_eq!(body["args"], json!(run.args));
    assert_eq!(body["command_line"], json!(run.command_line));
    let exec = &body["exec"];
    let keys: BTreeSet<&str> = exec
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    let expected: BTreeSet<&str> = ["program", "args", "env_remove", "env", "cwd"].into();
    assert_eq!(keys, expected);
    assert_eq!(exec["program"], json!(run.program));
    assert_eq!(exec["args"], json!(run.args));
    assert_eq!(exec["env_remove"], json!(run.env.remove));
    assert_eq!(exec["env"], json!(run.env.set));
    assert_eq!(exec["cwd"], json!(run.env.cwd.to_string_lossy()));
}

fn status(state: CliAuthState, account: Option<&str>) -> CliAuthStatus {
    CliAuthStatus {
        catalog_id: ENTRY.to_owned(),
        state,
        account_label: account.map(str::to_owned),
        checked_at: 0,
    }
}

#[test]
fn recheck_reports_state_and_account() {
    let logged_in = recheck_view(&status(CliAuthState::LoggedIn, Some("someone")));
    assert_eq!(logged_in["state"], json!("logged_in"));
    assert_eq!(logged_in["logged_in"], json!(true));
    assert_eq!(logged_in["account"], json!("someone"));

    let logged_out = recheck_view(&status(CliAuthState::LoggedOut, None));
    assert_eq!(logged_out["state"], json!("logged_out"));
    assert_eq!(logged_out["logged_in"], json!(false));
    assert!(logged_out.get("account").is_none());
}
