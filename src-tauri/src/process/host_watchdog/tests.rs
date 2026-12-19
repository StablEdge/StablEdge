use std::io::Cursor;
use std::process::Command;
use std::sync::mpsc;

use super::guard::{forward_lines, leads_foreign_session, Guard};
use super::tests_support::{
    gone, group_of, grouped, is_zombie, kill_and_reap, pid_of, read_background_pid, registration_of,
    session_shell_with_job, shell_with_background, sleeper, wait_exit, wait_gone, wait_until,
    Cleanup, SURVIVE_OBSERVE,
};
use super::{procfs, sys, Registration};

/// 程序名里带空格和右括号的 `stat`；启动时刻（第 22 项）是 987654。
const STAT_WITH_TRICKY_NAME: &str =
    "4242 (we ird) na)me) S 1 4242 4242 0 -1 4194304 100 0 0 0 1 2 0 0 20 0 1 0 987654 1000 10";
const TRICKY_START_TIME: u64 = 987_654;
/// 同一行里的会话号（第 6 项）。
const TRICKY_SESSION: i32 = 4242;

fn new_guard() -> Guard {
    Guard::new(sys::parent_pid())
}

#[test]
fn registration_round_trips() {
    let registration = Registration {
        pid: 4242,
        start_time: TRICKY_START_TIME,
    };
    assert_eq!(
        Registration::parse(&registration.encode()),
        Some(registration)
    );
}

#[test]
fn registration_rejects_reserved_pids_and_garbage() {
    for line in [
        "0 5\n", "1 5\n", "-7 5\n", "abc\n", "12\n", "12 x\n", "\n", "",
    ] {
        assert_eq!(Registration::parse(line), None, "不该接受 {line:?}");
    }
    assert_eq!(Registration::of_process(0), None);
    assert_eq!(Registration::of_process(1), None);
}

#[test]
fn start_time_is_found_behind_a_tricky_program_name() {
    assert_eq!(
        procfs::parse_start_time(STAT_WITH_TRICKY_NAME),
        Some(TRICKY_START_TIME)
    );
    assert_eq!(procfs::parse_start_time("4242 (short) S 1 2"), None);
    assert_eq!(
        procfs::parse_session(STAT_WITH_TRICKY_NAME),
        Some(TRICKY_SESSION)
    );
    assert_eq!(procfs::parse_session("4242 (short) S 1"), None);
}

/// 看门进程自己所在的会话就是宿主的会话，按会话结束绝不能打到它。
#[test]
fn own_session_is_never_treated_as_a_registered_session() {
    assert!(leads_foreign_session(10, Some(10), Some(3)));
    assert!(!leads_foreign_session(10, Some(10), Some(10)));
    assert!(!leads_foreign_session(10, Some(10), None));
    assert!(!leads_foreign_session(10, Some(4), Some(3)));
    assert!(!leads_foreign_session(10, None, Some(3)));
}

/// 终端的情形：shell 是会话首进程，它的后台作业在另一个进程组里，按组结束够不着。
#[test]
fn guard_takes_jobs_of_a_session_leader_that_sit_in_other_groups() {
    let mut shell = session_shell_with_job(true).spawn().expect("spawn");
    let leader = pid_of(&shell);
    let job = read_background_pid(&mut shell);
    let _cleanup = Cleanup(vec![leader, job]);
    assert_ne!(
        group_of(job),
        Some(leader),
        "测试前提：作业要在另一个进程组里"
    );
    assert_eq!(
        procfs::session_of(job),
        Some(leader),
        "测试前提：作业和 shell 在同一个会话"
    );
    let mut guard = new_guard();
    guard.register(registration_of(&shell));
    assert_eq!(guard.tracked(), 1);

    guard.terminate_all();
    assert!(wait_exit(&mut shell), "shell 应被结束");
    assert!(wait_gone(job), "另一个进程组里的作业应被结束");
}

/// shell 已经退出、会话里只剩另一个进程组里的作业：登记项要留着，宿主没了时把作业带走。
#[test]
fn guard_takes_session_job_left_by_an_exited_leader() {
    let mut shell = session_shell_with_job(false).spawn().expect("spawn");
    let leader = pid_of(&shell);
    let job = read_background_pid(&mut shell);
    let _cleanup = Cleanup(vec![job]);
    assert!(wait_until(|| is_zombie(leader)), "shell 应已退出");
    assert_ne!(
        group_of(job),
        Some(leader),
        "测试前提：作业要在另一个进程组里"
    );
    let mut guard = new_guard();
    guard.register(registration_of(&shell));
    shell.wait().expect("reap");

    guard.sweep();
    assert_eq!(guard.tracked(), 1, "会话里还有进程，登记项要留着");
    assert!(!gone(job));

    guard.terminate_all();
    assert!(wait_gone(job), "留在会话里的作业应被结束");
    guard.sweep();
    assert_eq!(guard.tracked(), 0, "会话空了，登记项该清掉");
}

#[test]
fn start_time_exists_only_until_the_process_is_reaped() {
    let own = i32::try_from(std::process::id()).expect("pid fits");
    assert!(procfs::start_time(own).is_some());
    let mut child = Command::new("true").spawn().expect("spawn");
    let pid = pid_of(&child);
    child.wait().expect("wait");
    assert_eq!(procfs::start_time(pid), None);
}

#[test]
fn reader_skips_garbage_and_stops_when_the_host_end_closes() {
    let (lines, inbox) = mpsc::channel();
    forward_lines(Cursor::new(b"12 34\n\xff\xfe\n56 78".to_vec()), &lines);
    drop(lines);
    let parsed: Vec<_> = inbox
        .iter()
        .map(|line| Registration::parse(&line))
        .collect();
    assert_eq!(
        parsed,
        vec![
            Some(Registration {
                pid: 12,
                start_time: 34
            }),
            None,
            Some(Registration {
                pid: 56,
                start_time: 78
            }),
        ]
    );
}

#[test]
fn guard_takes_child_and_grandchild() {
    let mut shell = grouped(shell_with_background(true)).spawn().expect("spawn");
    let grandchild = read_background_pid(&mut shell);
    let _cleanup = Cleanup(vec![pid_of(&shell), grandchild]);
    let mut guard = new_guard();
    guard.register(registration_of(&shell));
    assert_eq!(guard.tracked(), 1);

    std::thread::sleep(SURVIVE_OBSERVE);
    guard.sweep();
    assert_eq!(guard.tracked(), 1, "还活着的登记项不该被清掉");
    assert!(
        !gone(grandchild) && matches!(shell.try_wait(), Ok(None)),
        "宿主还在时不该动登记过的进程"
    );

    guard.terminate_all();
    assert!(wait_exit(&mut shell), "子进程应被结束");
    assert!(wait_gone(grandchild), "孙进程应被结束");
}

/// 命令已经跑完、只留下后台进程的情况（Agent 跑了一条 `some-server &`）。
#[test]
fn guard_takes_background_process_left_by_an_exited_leader() {
    let mut shell = grouped(shell_with_background(false))
        .spawn()
        .expect("spawn");
    let leader = pid_of(&shell);
    let background = read_background_pid(&mut shell);
    let _cleanup = Cleanup(vec![background]);
    assert!(wait_until(|| is_zombie(leader)), "sh 应已退出");
    let mut guard = new_guard();
    guard.register(registration_of(&shell));
    shell.wait().expect("reap");

    guard.sweep();
    assert_eq!(guard.tracked(), 1, "组里还有进程，登记项要留着");
    assert!(!gone(background));

    guard.terminate_all();
    assert!(wait_gone(background), "留下的后台进程应被结束");
}

#[test]
fn guard_drops_registration_whose_start_time_does_not_match() {
    let mut child = grouped(sleeper()).spawn().expect("spawn");
    let _cleanup = Cleanup(vec![pid_of(&child)]);
    let mut stale = registration_of(&child);
    stale.start_time += 1;
    let mut guard = new_guard();
    guard.register(stale);
    assert_eq!(guard.tracked(), 0);

    guard.terminate_all();
    std::thread::sleep(SURVIVE_OBSERVE);
    assert!(
        matches!(child.try_wait(), Ok(None)),
        "对不上的登记不该导致任何进程被结束"
    );
    kill_and_reap(&mut child);
}

#[test]
fn guard_never_tracks_the_host_or_itself() {
    let mut stand_in_host = grouped(sleeper()).spawn().expect("spawn");
    let _cleanup = Cleanup(vec![pid_of(&stand_in_host)]);
    let mut guard = Guard::new(pid_of(&stand_in_host));
    guard.register(registration_of(&stand_in_host));
    guard.register(Registration::of_process(std::process::id()).expect("self"));
    assert_eq!(guard.tracked(), 0);
    kill_and_reap(&mut stand_in_host);
}

/// 没自立进程组的子进程和宿主同组：只能结束它本身，按组结束会打到宿主。
#[test]
fn guard_takes_only_the_process_when_it_shares_a_group() {
    let mut registered = sleeper().spawn().expect("spawn");
    let mut bystander = sleeper().spawn().expect("spawn");
    let _cleanup = Cleanup(vec![pid_of(&registered), pid_of(&bystander)]);
    let mut guard = new_guard();
    guard.register(registration_of(&registered));
    assert_eq!(guard.tracked(), 1);

    guard.terminate_all();
    assert!(wait_exit(&mut registered), "登记过的进程应被结束");
    std::thread::sleep(SURVIVE_OBSERVE);
    assert!(
        matches!(bystander.try_wait(), Ok(None)),
        "同组里没登记的进程不该被波及"
    );
    kill_and_reap(&mut bystander);
}

#[test]
fn guard_forgets_entries_that_have_nothing_left() {
    let mut child = grouped(sleeper()).spawn().expect("spawn");
    let _cleanup = Cleanup(vec![pid_of(&child)]);
    let mut guard = new_guard();
    guard.register(registration_of(&child));
    assert_eq!(guard.tracked(), 1);

    kill_and_reap(&mut child);
    guard.sweep();
    assert_eq!(guard.tracked(), 0);
}
