//! 池满时的排队：按仓库先来后到，不分窗口和对话。
//!
//! 只在进程内。排队方（sidecar）拿着票号长轮询 `acquire`，每次轮询刷新存活时间；
//! 超过 [`TICKET_TTL`] 没来轮询的票视为放弃（子代理被取消、sidecar 重启），不再挡后面的人。

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::Notify;

/// 长轮询单次最多等这么久就返回 `queued`，排队方再来一次即续票。
pub const MAX_WAIT: Duration = Duration::from_secs(25);
/// 票的存活时间：明显长于一次长轮询，留出网络与调度的余量。
const TICKET_TTL: Duration = Duration::from_secs(90);
/// 错过唤醒时的兜底复查间隔。
pub(super) const RECHECK: Duration = Duration::from_secs(2);
const TICKET_LEN: usize = 16;

struct Waiter {
    ticket: String,
    repo_key: String,
    seen: Instant,
}

fn waiters() -> &'static Mutex<VecDeque<Waiter>> {
    static WAITERS: OnceLock<Mutex<VecDeque<Waiter>>> = OnceLock::new();
    WAITERS.get_or_init(Default::default)
}

/// 槽位释放、排队方放弃时唤醒所有等待者重新抢位。
pub(super) fn notify() -> &'static Notify {
    static NOTIFY: OnceLock<Notify> = OnceLock::new();
    NOTIFY.get_or_init(Notify::new)
}

pub(super) fn new_ticket() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..TICKET_LEN].to_string()
}

/// 这张票前面还有几个人（同仓库、未过期）；票不在队里时是同仓库排队的总人数。
/// 顺带清掉过期票、刷新这张票的存活时间。
pub(super) fn ahead(repo_key: &str, ticket: &str) -> usize {
    let mut queue = waiters().lock().expect("sandbox queue poisoned");
    let now = Instant::now();
    queue.retain(|w| now.duration_since(w.seen) < TICKET_TTL);
    let mut ahead = 0;
    for waiter in queue.iter_mut() {
        if waiter.ticket == ticket {
            waiter.seen = now;
            return ahead;
        }
        if waiter.repo_key == repo_key {
            ahead += 1;
        }
    }
    ahead
}

/// 票不在队里时排到队尾。
pub(super) fn join(repo_key: &str, ticket: &str) {
    let mut queue = waiters().lock().expect("sandbox queue poisoned");
    if queue.iter().any(|w| w.ticket == ticket) {
        return;
    }
    queue.push_back(Waiter {
        ticket: ticket.to_string(),
        repo_key: repo_key.to_string(),
        seen: Instant::now(),
    });
}

/// 同仓库在排队的人数（不含过期票）。
pub(super) fn waiting(repo_key: &str) -> usize {
    let now = Instant::now();
    waiters()
        .lock()
        .expect("sandbox queue poisoned")
        .iter()
        .filter(|w| w.repo_key == repo_key && now.duration_since(w.seen) < TICKET_TTL)
        .count()
}

pub(super) fn leave(ticket: &str) {
    let removed = {
        let mut queue = waiters().lock().expect("sandbox queue poisoned");
        let before = queue.len();
        queue.retain(|w| w.ticket != ticket);
        before != queue.len()
    };
    if removed {
        notify().notify_waiters();
    }
}
