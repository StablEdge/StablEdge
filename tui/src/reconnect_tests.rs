use std::time::Duration;

use super::{
    next_interval, plan, should_spawn, Plan, RETRY_INTERVAL, RETRY_MAX_INTERVAL, SPAWN_GRACE,
};
use crate::bridge::Fallback;

// `plan` / `should_spawn` 是纯函数，各平台都测。方案 C 起 Linux 纯终端包自带独立宿主，
// 断线后和其他平台一样按 `plan` 决定要不要拉起，不再单分 Linux。

#[test]
fn only_external_hosts_without_no_spawn_are_respawned() {
    assert_eq!(plan(Fallback::Spawn, true, true), Plan::Spawn);
    // 启动时连的是已有宿主（Ready → Fail），本机也装了宿主：断了可以自己拉起。
    assert_eq!(plan(Fallback::Fail, true, true), Plan::Spawn);
    // `--no-spawn`、没有独立宿主程序：只等。
    assert_eq!(plan(Fallback::Fail, false, true), Plan::WaitOnly);
    assert_eq!(plan(Fallback::Spawn, true, false), Plan::WaitOnly);
    // 旧版图形版占着单实例：再起宿主会被单实例插件结束，只等。
    assert_eq!(plan(Fallback::Occupied, true, true), Plan::WaitOnly);
}

#[test]
fn retry_interval_backs_off_to_the_cap() {
    let mut interval = RETRY_INTERVAL;
    let mut seen = vec![interval];
    for _ in 0..5 {
        interval = next_interval(interval);
        seen.push(interval);
    }
    assert_eq!(seen[1], RETRY_INTERVAL * 2);
    assert!(seen.iter().all(|i| *i <= RETRY_MAX_INTERVAL));
    assert_eq!(*seen.last().unwrap(), RETRY_MAX_INTERVAL);
}

#[test]
fn spawns_once_after_the_grace_period() {
    let short = SPAWN_GRACE - Duration::from_millis(1);
    assert!(!should_spawn(Plan::Spawn, false, short));
    assert!(should_spawn(Plan::Spawn, false, SPAWN_GRACE));
    assert!(!should_spawn(Plan::Spawn, true, SPAWN_GRACE * 10));
    assert!(!should_spawn(Plan::WaitOnly, false, SPAWN_GRACE * 10));
}
