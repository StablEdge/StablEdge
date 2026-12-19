//! 只验证宿主这一侧：怎么认计数、文件不在或后来才出现时怎么办。临时目录里的普通文件挂不上变化通知，
//! 所以这里走的都是「定时去读」那条路；真 cgroup 文件上的通知由虚拟机里的端到端用例管。

use std::fs;
use std::path::Path;
use std::time::Duration;

use tokio::runtime::Handle;

use super::{over_limit_now, Events, Watch, EVENTS_FILE};

/// 实测抄下来的三份读数：22.04 上超限的一次（只杀一个进程）、24.04 上超限的一次（整组一起杀）、没超限的一次。
const OVER_ONE_KILLED: &str = "low 0\nhigh 0\nmax 36\noom 1\noom_kill 1\n";
const OVER_GROUP_KILLED: &str = "low 0\nhigh 0\nmax 18\noom 1\noom_kill 4\noom_group_kill 1\n";
const WITHIN: &str = "low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\noom_group_kill 0\n";
/// 整台机器内存耗尽、内核挑中这一组里的进程：有进程被杀，但这一组自己没碰到上限。
const KILLED_BY_THE_SYSTEM: &str = "low 0\nhigh 0\nmax 0\noom 0\noom_kill 1\noom_group_kill 0\n";
/// 比盯着的任务两次去读的间隔长，比它等文件出现的时限短。
const LONGER_THAN_A_TICK: Duration = Duration::from_millis(1500);
const SHORT_WHILE: Duration = Duration::from_millis(150);

fn write_events(directory: &Path, text: &str) {
    fs::write(directory.join(EVENTS_FILE), text).expect("write memory.events");
}

#[test]
fn over_the_limit_needs_both_counters() {
    for (text, over) in [
        (OVER_ONE_KILLED, true),
        (OVER_GROUP_KILLED, true),
        (WITHIN, false),
        (KILLED_BY_THE_SYSTEM, false),
        // 碰到过上限但没有进程被杀（比如回收页缓存以后分配成功了）。
        ("oom 3\noom_kill 0\n", false),
    ] {
        let events = Events::parse(text).expect("both counters are there");
        assert_eq!(events.over_limit(), over, "{text:?}");
    }
}

#[test]
fn readings_that_cannot_be_understood_are_not_a_verdict() {
    for text in [
        "",
        "oom_kill 1\n",
        "oom 1\n",
        "oom 1\noom_kill many\n",
        "oom -1\noom_kill 1\n",
        // 名字要整个对上：`oom_group_kill` 不能当成 `oom` 或 `oom_kill`。
        "oom_group_kill 1\noom_kill_total 1\n",
    ] {
        assert_eq!(Events::parse(text), None, "{text:?}");
    }
}

#[test]
fn reading_a_directory_now_tells_over_within_and_unknown_apart() {
    let directory = tempfile::tempdir().expect("tempdir");
    // 文件不在、目录不在：不知道，不是「没超限」。
    assert_eq!(over_limit_now(directory.path()), None);
    assert_eq!(over_limit_now(&directory.path().join("absent")), None);
    write_events(directory.path(), WITHIN);
    assert_eq!(over_limit_now(directory.path()), Some(false));
    write_events(directory.path(), "not a counter file");
    assert_eq!(over_limit_now(directory.path()), None);
    write_events(directory.path(), OVER_GROUP_KILLED);
    assert_eq!(over_limit_now(directory.path()), Some(true));
    // 大得不像计数文件的不认。
    write_events(
        directory.path(),
        &format!("{OVER_ONE_KILLED}{}", "x 0\n".repeat(2000)),
    );
    assert_eq!(over_limit_now(directory.path()), None);
}

#[tokio::test]
async fn watch_reports_a_file_that_appears_later_and_is_over_the_limit() {
    let directory = tempfile::tempdir().expect("tempdir");
    let mut watch = Watch::start(&Handle::current(), directory.path().to_owned());
    tokio::time::sleep(SHORT_WHILE).await;
    assert!(!watch.seen_over_limit());
    write_events(directory.path(), OVER_ONE_KILLED);
    tokio::time::timeout(LONGER_THAN_A_TICK, watch.over_limit())
        .await
        .expect("reported");
    assert!(watch.seen_over_limit());
    // 盯到过以后再问，立刻返回。
    tokio::time::timeout(SHORT_WHILE, watch.over_limit())
        .await
        .expect("still reported");
}

#[tokio::test]
async fn watch_reports_counters_that_change_while_it_runs() {
    let directory = tempfile::tempdir().expect("tempdir");
    write_events(directory.path(), WITHIN);
    let mut watch = Watch::start(&Handle::current(), directory.path().to_owned());
    // 没超限的时候不返回；等的那一方中途放弃不丢后来的消息。
    assert!(tokio::time::timeout(SHORT_WHILE, watch.over_limit())
        .await
        .is_err());
    write_events(directory.path(), KILLED_BY_THE_SYSTEM);
    assert!(tokio::time::timeout(LONGER_THAN_A_TICK, watch.over_limit())
        .await
        .is_err());
    write_events(directory.path(), OVER_GROUP_KILLED);
    tokio::time::timeout(LONGER_THAN_A_TICK, watch.over_limit())
        .await
        .expect("reported");
}

#[tokio::test]
async fn report_nobody_waited_for_is_still_seen_afterwards() {
    let directory = tempfile::tempdir().expect("tempdir");
    write_events(directory.path(), OVER_ONE_KILLED);
    let mut watch = Watch::start(&Handle::current(), directory.path().to_owned());
    tokio::time::sleep(SHORT_WHILE).await;
    assert!(watch.seen_over_limit());
}

#[tokio::test]
async fn watch_that_never_finds_the_file_stays_silent_and_stops_when_dropped() {
    let directory = tempfile::tempdir().expect("tempdir");
    let missing = directory.path().join("gone");
    let mut watch = Watch::start(&Handle::current(), missing);
    assert!(tokio::time::timeout(SHORT_WHILE, watch.over_limit())
        .await
        .is_err());
    assert!(!watch.seen_over_limit());
    let task = watch.task.abort_handle();
    drop(watch);
    tokio::time::sleep(SHORT_WHILE).await;
    assert!(task.is_finished());
}
