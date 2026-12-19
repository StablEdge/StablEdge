//! 测试用（只在 Linux 上）：让 `sh` 起的子进程报告自己是不是进程组长，或者再起一个后台进程、
//! 看它有没有被一起结束。各调用点的测试共用，路径是 `process::host_job::group_probe`。

use std::path::Path;
use std::time::{Duration, Instant};

/// 只用 shell 内建命令，输出一行 `group-probe <进程号> <进程组号>`。
pub(crate) const SCRIPT: &str =
    r#"read -r pid comm state ppid pgid rest < /proc/$$/stat; echo "group-probe $$ $pgid""#;
const MARK: &str = "group-probe ";
/// `/proc/<pid>/stat` 里进程名之后依次是状态、父进程号、进程组号。
const GROUP_INDEX_AFTER_NAME: usize = 2;
/// 已经结束、还没被回收的进程的状态。
const STATE_EXITED_UNREAPED: &str = "Z";

/// 起一个后台进程，把它的进程号写进 `$1`，然后一直等着它。
const BACKGROUND_SCRIPT: &str = r#"sleep 30 & echo $! > "$1"; wait"#;
/// 起一个后台进程，把它的进程号写进 `$1`，然后自己立刻退出（后台进程留在同一个进程组里）。
const LEAVING_SCRIPT: &str = r#"sleep 30 & echo $! > "$1""#;
/// `sh -c <脚本> <名字> <$1>` 里的名字，只出现在 shell 自己的报错里。
const BACKGROUND_SCRIPT_NAME: &str = "group-probe";
const WAIT_LIMIT: Duration = Duration::from_secs(10);
const WAIT_POLL: Duration = Duration::from_millis(20);

/// 在输出里找到那一行：进程号和进程组号相同，才算自立了进程组。
pub(crate) fn output_shows_group_leader(output: &str) -> bool {
    let report = output
        .lines()
        .find_map(|line| line.split_once(MARK))
        .map(|(_, report)| report)
        .unwrap_or_else(|| panic!("输出里没有 group-probe 一行：{output}"));
    let mut numbers = report.split_whitespace();
    let pid = numbers.next();
    pid.is_some() && pid == numbers.next()
}

/// `/proc/<pid>/stat` 里进程名之后的各项。进程名里可以有空格和括号，从最后一个右括号往后数才稳。
fn fields_after_name(stat: &str) -> impl Iterator<Item = &str> {
    let (_, after_name) = stat.rsplit_once(')').expect("进程名");
    after_name.split_whitespace()
}

pub(crate) fn pid_leads_group(pid: u32) -> bool {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).expect("stat");
    let group = fields_after_name(&stat).nth(GROUP_INDEX_AFTER_NAME);
    group == Some(pid.to_string().as_str())
}

/// 一条会再起一个后台进程的命令；后台进程的进程号写进 `pid_file`。
pub(crate) fn command_with_background_process(pid_file: &Path) -> tokio::process::Command {
    background_command(BACKGROUND_SCRIPT, pid_file)
}

/// 一条起完后台进程就自己退出的命令；后台进程的进程号写进 `pid_file`。
pub(crate) fn command_leaving_a_background_process(pid_file: &Path) -> tokio::process::Command {
    background_command(LEAVING_SCRIPT, pid_file)
}

fn background_command(script: &str, pid_file: &Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new("sh");
    command
        .args(["-c", script, BACKGROUND_SCRIPT_NAME])
        .arg(pid_file);
    command
}

/// 等后台进程把进程号写出来（带上换行才算写完）。
pub(crate) async fn background_pid(pid_file: &Path) -> u32 {
    let deadline = Instant::now() + WAIT_LIMIT;
    loop {
        let text = std::fs::read_to_string(pid_file).unwrap_or_default();
        if let Some(pid) = text.strip_suffix('\n').and_then(|pid| pid.parse().ok()) {
            return pid;
        }
        assert!(Instant::now() < deadline, "后台进程一直没报进程号");
        tokio::time::sleep(WAIT_POLL).await;
    }
}

/// 进程已经结束：不在了，或者结束了还没被回收（进程名之后第一项是状态）。
fn has_exited(pid: u32) -> bool {
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => fields_after_name(&stat).next() == Some(STATE_EXITED_UNREAPED),
        Err(_) => true,
    }
}

/// 进程现在还活着（没退出，也不是退出了还没被回收）。
pub(crate) fn still_running(pid: u32) -> bool {
    !has_exited(pid)
}

/// 等一个进程结束；到时限还活着返回 `false`。
pub(crate) async fn exits_soon(pid: u32) -> bool {
    let deadline = Instant::now() + WAIT_LIMIT;
    while !has_exited(pid) {
        if Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(WAIT_POLL).await;
    }
    true
}
