//! 真跑 Bash，验终端和用户自己的历史文件（`~/.bash_history`）互不串：
//! - 用户的终端：预载的命令只进内存，退出时不写进文件；文件里原有的历史照常读得到。
//! - 智能体的终端：不读也不写这个文件；第一个提示符不会替历史里的旧命令报「命令结束」，
//!   之后发的命令照常拿到自己的结束记号；用户启动文件里设了「这些命令不记历史」也一条不漏。
//!
//! 前三条用宿主给这种终端配的命令行和环境变量（`shell_integration::build`）直接起 Bash，家目录
//! 指到临时目录、输入从管道喂，所以看得了文件。最后一条走真的常驻会话，家目录是真的，只从会话输出验。
//!
//! Unix 上默认跑。Windows 上要 PATH 里的 `bash` 是 Git Bash，默认忽略，用 `--ignored` 单跑。

use super::agent_grant_tests::{manager, settled_cursor};
use super::constants::BASH_INTEGRATION_RELATIVE_PATH;
use super::shell_integration;
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};

const BASH_INTEGRATION: &str = include_str!("../../resources/terminal/bash-integration.sh");
const UNTIL_DONE: TerminalWaitUntil = TerminalWaitUntil::CommandDone;
const WAIT_SECS: u64 = 30;
/// 集成脚本报「跑了哪条命令」的记号：开头、结尾，中间是命令的 base64。
const COMMAND_START: &str = "\x1b]633;E;stabledge;";
const MARKER_END: char = '\x07';
/// 一条命令正常跑完时的结束记号。
const COMMAND_DONE_OK: &str = "\x1b]633;D;stabledge;0\x07";
/// 发给常驻会话的命令和它打出的字。输出靠引号拼出来，和回显的命令行分得开。
const PROBE_COMMAND: &str = "echo HIST'ORY'_OK";
const PROBE_OUTPUT: &str = "HISTORY_OK";
/// 会话启动时宿主自己发的那条切目录命令的开头（`bootstrap::change_directory_payload`）。
const CHANGE_DIRECTORY_PREFIX: &str = "cd ";

/// 临时家目录里的历史文件、里面原有的一条、预载的两条（只进历史，不会被执行）。
const HISTORY_FILE_NAME: &str = ".bash_history";
const OLD_ENTRY: &str = "stabledge-old-entry";
const PRELOADED: [&str; 2] = ["stabledge-preloaded-one", "stabledge-preloaded-two"];
/// 从管道喂给 Bash 的：列出内存里的历史、跑一条命令；最后总是退出。
const LIST_HISTORY: &str = "history";
const TYPED_COMMAND: &str = "echo stabledge-typed";
const LIST_THEN_TYPE: [&str; 2] = [LIST_HISTORY, TYPED_COMMAND];
const EXIT: &str = "exit";
/// 临时家目录里的启动文件，和一份让 Bash 少记历史的设置：连着重复的、空格开头的、匹配模式的都不记，
/// 历史长度还设成 0（Ubuntu 默认的 `~/.bashrc` 就带第一项）。
const STARTUP_FILE_NAME: &str = ".bashrc";
const NO_STARTUP_SETTINGS: &str = "";
const HISTORY_FILTERS: &str =
    "HISTCONTROL=ignoreboth\nHISTIGNORE='echo stabledge-skipped*'\nHISTSIZE=0\n";
/// 在上面那份设置下敢进去的四行，和它们该被报成的样子（集成脚本会去掉命令前面的空格）。
const REPEATED_COMMAND: &str = "echo stabledge-dup";
const SPACED_COMMAND: &str = " echo stabledge-spaced";
const PATTERN_COMMAND: &str = "echo stabledge-skipped-by-pattern";
const FILTERED_INPUT: [&str; 4] = [
    REPEATED_COMMAND,
    REPEATED_COMMAND,
    SPACED_COMMAND,
    PATTERN_COMMAND,
];
/// 跑用例的环境里要是带着这些，会改掉 Bash 记历史的方式，起之前去掉。
const INHERITED_HISTORY_ENV: [&str; 6] = [
    "HISTFILE",
    "HISTSIZE",
    "HISTFILESIZE",
    "HISTCONTROL",
    "HISTIGNORE",
    "PROMPT_COMMAND",
];

/// 把集成脚本摆进用例的资源目录。默认 shell 不是 Bash 的系统上 `manager` 不替我们摆。
fn place_bash_integration(root: &Path) {
    let script = root.join(BASH_INTEGRATION_RELATIVE_PATH);
    let script_dir = script.parent().expect("script dir");
    std::fs::create_dir_all(script_dir).expect("create script dir");
    std::fs::write(&script, BASH_INTEGRATION).expect("write bash integration");
}

/// 在临时家目录里把这种终端的 Bash 起一遍：启动文件写成 `startup_settings`，把 `typed` 逐行喂进去，
/// 再喂一行退出，等它结束。返回（标准输出，退出后历史文件里的各行）。
fn run_in_fresh_home(
    owner: TerminalOwner,
    preload: &[String],
    startup_settings: &str,
    typed: &[&str],
) -> (String, Vec<String>) {
    let dir = tempfile::tempdir().unwrap();
    place_bash_integration(dir.path());
    let home = dir.path().join("home");
    std::fs::create_dir_all(&home).expect("create home");
    let history_file = home.join(HISTORY_FILE_NAME);
    std::fs::write(&history_file, format!("{OLD_ENTRY}\n")).expect("seed history file");
    std::fs::write(home.join(STARTUP_FILE_NAME), startup_settings).expect("write startup file");

    let shell = shell_integration::build(dir.path(), TerminalShellKind::Bash, owner, preload)
        .expect("integration");
    let (program, args) = shell.argv.split_first().expect("argv");
    let mut command = Command::new(program);
    command
        .args(args)
        .env("HOME", &home)
        .current_dir(&home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for name in INHERITED_HISTORY_ENV {
        command.env_remove(name);
    }
    for (name, value) in shell.env {
        command.env(name, value);
    }
    let mut child = command.spawn().expect("spawn bash");
    let mut input = String::new();
    for line in typed.iter().copied().chain([EXIT]) {
        input.push_str(line);
        input.push('\n');
    }
    let mut stdin = child.stdin.take().expect("stdin");
    stdin.write_all(input.as_bytes()).expect("write input");
    drop(stdin);
    let output = child.wait_with_output().expect("wait bash");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "bash failed: {stderr}");

    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let saved = std::fs::read_to_string(&history_file).expect("read history file");
    (stdout, saved.lines().map(str::to_owned).collect())
}

#[test]
#[cfg_attr(
    not(unix),
    ignore = "needs Git Bash as `bash` on PATH; run with --ignored"
)]
// mac 分支（保护清单 §62）：macOS 的用户终端起 zsh，不走 Bash 集成，这条不适用。
#[cfg_attr(
    target_os = "macos",
    ignore = "macOS user terminals run zsh, not the Bash integration"
)]
fn preloaded_commands_stay_out_of_the_users_history_file() {
    let preload: Vec<String> = PRELOADED.iter().map(|item| item.to_string()).collect();
    let (stdout, saved) = run_in_fresh_home(
        TerminalOwner::User,
        &preload,
        NO_STARTUP_SETTINGS,
        &LIST_THEN_TYPE,
    );

    // 内存里：文件里原有的在前，预载的接在后面，上箭头两样都翻得到。
    let old = stdout.find(OLD_ENTRY).expect("old entry is listed");
    let preloaded = stdout.find(PRELOADED[0]).expect("preload is listed");
    assert!(old < preloaded, "{stdout:?}");
    assert!(stdout.contains(PRELOADED[1]), "{stdout:?}");

    // 文件里：原有的还在，这次敲的追加进去了，预载的一条都没有。
    let has = |line: &str| saved.iter().any(|item| item == line);
    assert!(has(OLD_ENTRY), "{saved:?}");
    assert!(has(TYPED_COMMAND), "{saved:?}");
    assert!(!PRELOADED.iter().copied().any(has), "{saved:?}");
}

#[test]
#[cfg_attr(
    not(unix),
    ignore = "needs Git Bash as `bash` on PATH; run with --ignored"
)]
fn agent_sessions_neither_read_nor_write_the_users_history_file() {
    let (stdout, saved) = run_in_fresh_home(
        TerminalOwner::Agent,
        &[],
        NO_STARTUP_SETTINGS,
        &LIST_THEN_TYPE,
    );

    assert!(!stdout.contains(OLD_ENTRY), "{stdout:?}");
    assert!(stdout.contains(COMMAND_DONE_OK), "{stdout:?}");
    assert_eq!(saved, [OLD_ENTRY]);
}

/// 这段输出里报过的命令，按先后。
fn commands_reported_in(text: &str) -> Vec<String> {
    let mut commands = Vec::new();
    for rest in text.split(COMMAND_START).skip(1) {
        let encoded = rest.split(MARKER_END).next().unwrap_or_default();
        let command = STANDARD.decode(encoded).expect("command base64");
        commands.push(String::from_utf8_lossy(&command).into_owned());
    }
    commands
}

#[test]
#[cfg_attr(
    not(unix),
    ignore = "needs Git Bash as `bash` on PATH; run with --ignored"
)]
fn agent_sessions_report_commands_the_users_settings_keep_out_of_history() {
    let (stdout, saved) =
        run_in_fresh_home(TerminalOwner::Agent, &[], HISTORY_FILTERS, &FILTERED_INPUT);

    // 等命令结束的一方只认结束记号：四条都要报，少一条就是那条跑完了也等不到。
    let reported = commands_reported_in(&stdout);
    let expected = FILTERED_INPUT.map(str::trim_start);
    assert_eq!(reported, expected, "{stdout:?}");
    assert_eq!(saved, [OLD_ENTRY]);
}

/// 会话从头到现在报过的命令，按先后。
async fn reported_commands(mgr: &TerminalSessionManager, shell_id: &str) -> Vec<String> {
    let chunk = mgr.read_chunk(shell_id, 0).await.expect("read chunk");
    assert!(!chunk.truncated, "session output was truncated");
    let raw = STANDARD
        .decode(chunk.data_base64.as_bytes())
        .expect("chunk base64");
    commands_reported_in(&String::from_utf8_lossy(&raw))
}

#[tokio::test]
#[cfg_attr(
    not(unix),
    ignore = "needs Git Bash as `bash` on PATH; run with --ignored"
)]
// mac 分支（保护清单 M7、§62）：macOS 宿主用环境变量静默切目录，不往终端写 `cd`，首个提示符也不报
// 命令结束，这条「启动只跑宿主发的切目录」的前提不成立。
#[cfg_attr(
    target_os = "macos",
    ignore = "macOS hosts change directory silently (M7); no startup cd is reported"
)]
async fn agent_bash_session_reports_only_its_own_commands() {
    let dir = tempfile::tempdir().unwrap();
    place_bash_integration(dir.path());
    let mgr = manager(dir.path());
    let agent = TerminalOwner::Agent;
    let info = mgr
        .create(CreateParams {
            owner: agent,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::Bash,
            shell_command_line: None,
            command: String::new(),
            cwd: dir.path().to_path_buf(),
            remote: None,
        })
        .await
        .expect("create");
    let id = info.shell_id.as_str();

    // 没有初始命令时，启动只跑宿主发的那条切目录。
    let started = mgr
        .wait_until(id, WAIT_SECS, None, 0, UNTIL_DONE)
        .await
        .unwrap();
    assert!(started.command_done, "startup: {:?}", started.output_delta);

    let from = settled_cursor(&mgr, id).await;
    mgr.write(id, &format!("{PROBE_COMMAND}\n"), agent)
        .await
        .expect("write probe");
    let done = mgr
        .wait_until(id, WAIT_SECS, None, from, UNTIL_DONE)
        .await
        .unwrap();
    assert!(done.command_done, "probe: {:?}", done.output_delta);
    assert_eq!(done.command_exit_code, Some(0));
    assert!(
        done.output_delta.contains(PROBE_OUTPUT),
        "probe: {:?}",
        done.output_delta
    );

    // 报过的命令只该有两条：切目录和上面那条。多出来的就是从用户历史文件里读进来的旧命令。
    settled_cursor(&mgr, id).await;
    let reported = reported_commands(&mgr, id).await;
    let [change_directory, probe] = reported.as_slice() else {
        panic!("commands from the user's history leaked in: {reported:?}");
    };
    assert!(
        change_directory.starts_with(CHANGE_DIRECTORY_PREFIX),
        "{reported:?}"
    );
    assert_eq!(probe, PROBE_COMMAND);
    mgr.kill(id, agent).await.expect("kill");
}
