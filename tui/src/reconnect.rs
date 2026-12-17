//! 断线自动重连：宿主那头断了（图形版退出、无窗口宿主被结束）
//! 以后，在后台每隔一会儿再连一次桥；连上了把新连接送回主循环（[`Reconnect::Done`]）。
//!
//! 一直连不上时要不要自己拉起宿主（[`Plan`]）：
//! - 旧版图形版占着单实例（`Fallback::Occupied`）、`--no-spawn`、本机没有独立宿主程序：只等。
//! - 否则先等 [`SPAWN_GRACE`]（给图形版重启、别的窗口先拉起宿主留时间），还连不上就拉起
//!   独立宿主的 `--headless` 一次，然后接着等。几个窗口同时拉起时，多出来的被单实例插件结束。
//! - 拉起的宿主拿不到宿主锁（75）：占锁的可能正在退，按 [`Backoff`] 隔一会儿再拉起。
//!
//! 不设总的放弃时间：用户随时可以 Ctrl+C 退出；只有新宿主版本谈不拢、拉不起宿主、
//! 连续被锁挡回太多次时才停。

use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use crate::bridge::{self, Backoff, EarlyExit, Fallback, Next};
use crate::handshake::Failure;
use crate::msg::{Msg, Reconnect};

/// 第一次重试前等多久；之后每次翻倍，最多 [`RETRY_MAX_INTERVAL`]。
pub const RETRY_INTERVAL: Duration = Duration::from_secs(1);
pub const RETRY_MAX_INTERVAL: Duration = Duration::from_secs(5);
/// 断线后先等多久再自己拉起宿主。
pub const SPAWN_GRACE: Duration = Duration::from_secs(3);

/// 连不上时能不能自己拉起宿主。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plan {
    WaitOnly,
    Spawn,
}

/// `fallback`：本次启动时定的宿主来源；`spawn_allowed`：没加 `--no-spawn`；
/// `external_host`：本机找得到独立宿主程序。
pub fn plan(fallback: Fallback, spawn_allowed: bool, external_host: bool) -> Plan {
    match fallback {
        Fallback::Occupied => Plan::WaitOnly,
        Fallback::Fail | Fallback::Spawn if spawn_allowed && external_host => Plan::Spawn,
        Fallback::Fail | Fallback::Spawn => Plan::WaitOnly,
    }
}

/// 下一次重试前等多久。
pub fn next_interval(current: Duration) -> Duration {
    (current * 2).min(RETRY_MAX_INTERVAL)
}

/// 这次没连上以后要不要拉起宿主：允许拉、还没拉过、已经等够了宽限。
pub fn should_spawn(plan: Plan, spawned: bool, waited: Duration) -> bool {
    plan == Plan::Spawn && !spawned && waited >= SPAWN_GRACE
}

/// 起后台重连线程；结果以 [`Msg::Reconnect`] 送回主循环。
pub fn spawn(plan: Plan, tx: Sender<Msg>) {
    std::thread::spawn(move || {
        let outcome = run(plan);
        let _ = tx.send(Msg::Reconnect(outcome));
    });
}

fn run(plan: Plan) -> Reconnect {
    let started = Instant::now();
    let mut interval = RETRY_INTERVAL;
    let mut spawned = false;
    // 自己拉起的宿主：它报了「数据是新版本写的」之类就停下；拿不到锁（75）时排下一次拉起。
    let mut child = None;
    let mut backoff = Backoff::default();
    let mut respawn_at = None;
    loop {
        std::thread::sleep(interval);
        match bridge::try_bridge() {
            Ok((bridge, hello)) => {
                let connected = crate::startup::restore(bridge, hello, || {});
                return Reconnect::Done(Box::new(connected));
            }
            Err(Failure::Incompatible(hint)) => return Reconnect::Failed(hint),
            Err(Failure::Retry(_)) => {}
        }
        match bridge::poll_spawned(&mut child) {
            EarlyExit::KeepWaiting => {}
            EarlyExit::Stop(reason) => return Reconnect::Failed(reason),
            EarlyExit::Locked => {
                child = None;
                let Next::RetryAfter { delay, .. } = backoff.on_locked() else {
                    return Reconnect::Failed(bridge::exhausted_text());
                };
                respawn_at = Some(Instant::now() + delay);
                interval = delay;
                continue;
            }
        }
        let due = bridge::respawn_due(respawn_at, Instant::now());
        if should_spawn(plan, spawned, started.elapsed()) || due {
            spawned = true;
            respawn_at = None;
            match bridge::respawn_host() {
                Ok(spawned_host) => child = Some(spawned_host),
                Err(reason) => return Reconnect::Failed(reason),
            }
            // 刚拉起：从短间隔重新开始等它的桥。
            interval = RETRY_INTERVAL;
            continue;
        }
        interval = next_interval(interval);
    }
}

#[cfg(test)]
#[path = "reconnect_tests.rs"]
mod tests;
