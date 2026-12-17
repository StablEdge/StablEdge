//! `step=setup`（D3）的纯函数部分：哪些目录条目有初始化步骤、给出的命令是不是那组参数。
//! 按目录数据遍历，不写任何一家供应商。

use std::path::Path;

use super::*;
use crate::cli::catalog::types::CatalogItem;

fn cli_entries() -> impl Iterator<Item = &'static crate::cli::catalog::types::CliCatalogEntry> {
    crate::cli::catalog::all()
        .iter()
        .filter_map(|item| match item {
            CatalogItem::Cli(entry) => Some(&**entry),
            CatalogItem::RemoteMcp(_) => None,
        })
}

#[test]
fn only_device_code_entries_with_a_setup_list_have_a_setup_step() {
    for entry in cli_entries() {
        let expected = match &entry.login {
            LoginSpec::DeviceCode { setup, .. } => setup.as_deref(),
            LoginSpec::Terminal { .. } => None,
        };
        assert_eq!(setup_argv(&entry.login), expected, "{}", entry.id);
    }
}

#[test]
fn setup_command_is_the_setup_argv_of_the_entry() {
    let argv = vec!["init".to_owned(), "--a b".to_owned()];
    let login = LoginSpec::DeviceCode {
        start: Vec::new(),
        poll: Vec::new(),
        verification_url_pointer: String::new(),
        device_code_pointer: String::new(),
        setup: Some(argv.clone()),
    };
    let picked = setup_argv(&login).expect("has setup");
    let env = TerminalEnv {
        remove: Vec::new(),
        set: Default::default(),
        cwd: std::env::temp_dir(),
    };
    let run = run_yourself(Path::new("tool"), picked, env);
    assert_eq!(run.program, "tool");
    assert_eq!(run.args, argv);
    assert_eq!(
        run.command_line,
        command_line("tool", &argv, cfg!(windows)),
        "整行和终端类登录同一套转义"
    );
}

#[test]
fn entries_without_setup_have_no_setup_step() {
    let device = LoginSpec::DeviceCode {
        start: Vec::new(),
        poll: Vec::new(),
        verification_url_pointer: String::new(),
        device_code_pointer: String::new(),
        setup: None,
    };
    assert_eq!(setup_argv(&device), None);
    let terminal = LoginSpec::Terminal {
        argv: vec!["login".to_owned()],
    };
    assert_eq!(setup_argv(&terminal), None);
}
