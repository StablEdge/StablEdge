//! C10：终端前台跑的命令只从目录条目生成（program、args、环境），`recheck` 的结果与刷新信号。
//! 按目录数据遍历，不写任何一家供应商；不跑任何真实 CLI。

use std::path::Path;
use std::sync::Mutex;

use super::*;
use crate::cli::codes::LOCAL_CLI_CATALOG_NOT_FOUND;

const PROGRAM: &str = "/opt/tools/bin/tool";
const PATH_VALUE: &str = "/opt/stabledge/bin";

fn every_entry() -> impl Iterator<Item = &'static CliCatalogEntry> {
    crate::cli::catalog::cli_entries()
}

#[test]
fn login_commands_are_the_catalog_argv_with_the_visible_terminal_env() {
    for entry in every_entry() {
        let run = terminal_command(
            entry,
            Path::new(PROGRAM),
            CliLoginStep::Login,
            Some(PATH_VALUE),
        );
        match &entry.login {
            LoginSpec::Terminal { argv } => {
                let run = run.expect("terminal entries run in the terminal");
                assert_eq!(run.program, PROGRAM, "{}", entry.id);
                assert_eq!(&run.args, argv, "{}", entry.id);
                assert_eq!(run.env, terminal_env(entry, Some(PATH_VALUE)));
                assert_eq!(run.command_line, command_line(PROGRAM, argv, cfg!(windows)));
            }
            LoginSpec::DeviceCode { .. } => {
                assert!(
                    run.is_none(),
                    "device code logins stay in the host: {}",
                    entry.id
                );
            }
        }
    }
}

#[test]
fn setup_commands_are_the_catalog_setup_argv() {
    for entry in every_entry() {
        let run = terminal_command(entry, Path::new(PROGRAM), CliLoginStep::Setup, None);
        let expected = setup_argv(&entry.login);
        assert_eq!(
            run.as_ref().map(|run| run.args.as_slice()),
            expected,
            "{}",
            entry.id
        );
        if let Some(run) = run {
            assert_eq!(run.program, PROGRAM);
            assert_eq!(run.env, terminal_env(entry, None));
        }
    }
}

#[tokio::test]
async fn recheck_refreshes_the_status_and_sends_one_refresh_signal() {
    let root = tempfile::tempdir().expect("root");
    let sent = Mutex::new(Vec::new());
    let notify = |payload: CliCatalogChangedPayload| sent.lock().unwrap().push(payload.name);
    for entry in every_entry() {
        let before = sent.lock().unwrap().len();
        let Recheck::Status(status) = recheck(root.path(), &entry.id, &notify)
            .await
            .expect("recheck")
        else {
            panic!("CLI entries are login entries: {}", entry.id);
        };
        assert_eq!(status.catalog_id, entry.id);
        let names = sent.lock().unwrap();
        assert_eq!(names.len(), before + 1, "{}", entry.id);
        assert_eq!(names.last(), Some(&entry.bin));
    }
}

#[tokio::test]
async fn recheck_reports_non_login_entries_and_unknown_ids() {
    let root = tempfile::tempdir().expect("root");
    let calls = Mutex::new(0_usize);
    let notify = |_: CliCatalogChangedPayload| *calls.lock().unwrap() += 1;
    for item in crate::cli::catalog::all() {
        if let CatalogItem::RemoteMcp(_) = item {
            let result = recheck(root.path(), item.id(), &notify)
                .await
                .expect("found");
            assert!(matches!(result, Recheck::NotTerminal), "{}", item.id());
        }
    }
    let error = recheck(root.path(), "no-such-entry", &notify)
        .await
        .expect_err("unknown entry");
    assert_eq!(error.code, Some(LOCAL_CLI_CATALOG_NOT_FOUND));
    assert_eq!(*calls.lock().unwrap(), 0);
}
