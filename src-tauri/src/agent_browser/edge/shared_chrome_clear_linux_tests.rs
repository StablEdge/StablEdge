//! `shared_chrome_clear.rs` 里「专用 Chrome 开着」和「没开着」两条路的用例，从
//! `shared_chrome_clear_tests.rs` 挂进来，假浏览器那一套用它的。
//!
//! 要一个真进程来当浏览器进程，这里用的不是 Chrome：`sleep` 当一直开着的，`true` 当请它关就马上
//! 退的。连接仍是假的，所以「不带窗口起一次」起的是什么、清完有没有写回磁盘，这里测不到。

use super::*;
use crate::agent_browser::edge::process::EdgeProcess;
use crate::process::host_job::OWN_PROCESS_GROUP;
use std::cell::Cell;
use std::os::unix::process::CommandExt;
use std::process::Command;

const STAYS_OPEN: (&str, &[&str]) = ("sleep", &["30"]);
const EXITS_AT_ONCE: (&str, &[&str]) = ("true", &[]);
const CLOSE: &str = "Browser.close";
/// 清 Cookie 时依次发的两条。
const COOKIE_COMMANDS: [&str; 2] = ["Storage.clearCookies", "Storage.getCookies"];

/// 一个进程是 `program`、连接是 `cdp` 的专用 Chrome。
fn chrome((program, args): (&str, &[&str]), cdp: Arc<CdpClient>) -> Running {
    let child = Command::new(program)
        .args(args)
        .process_group(OWN_PROCESS_GROUP)
        .spawn()
        .expect("spawn the stand-in process");
    Running {
        process: EdgeProcess::adopt_for_test(child),
        cdp,
        blank_target: None,
    }
}

/// 交给 `clear_in` 的启动办法：记一笔，交出备好的那个。
async fn start_counted(starts: &Cell<usize>, hidden: Running) -> BackendResult<Running> {
    starts.set(starts.get() + 1);
    Ok(hidden)
}

async fn must_not_start() -> BackendResult<Running> {
    panic!("an open chrome must be cleared in place, not started again");
}

/// 开着：就在它身上清，不另起一个，也不关它。
#[tokio::test]
async fn an_open_chrome_is_cleared_in_place_and_stays_open() {
    let (cdp, seen) = connection(healthy);
    let mut slot = Some(chrome(STAYS_OPEN, cdp));
    clear_in(&mut slot, COOKIES, must_not_start)
        .await
        .expect("cleared");
    assert_eq!(methods(&seen), COOKIE_COMMANDS);
    assert!(slot.as_mut().expect("still in the slot").usable());
}

/// 没开着：起一次，清，请它关；清完槽里仍是空的，不会把这个不带窗口的当成用户的窗口留下。
#[tokio::test]
async fn a_closed_chrome_is_started_hidden_once_cleared_and_closed_again() {
    let (cdp, seen) = connection(healthy);
    let hidden = chrome(EXITS_AT_ONCE, cdp);
    let starts = Cell::new(0);
    let mut slot = None;
    clear_in(&mut slot, COOKIES, || start_counted(&starts, hidden))
        .await
        .expect("cleared");
    assert_eq!(starts.get(), 1);
    let mut sent = methods(&seen);
    assert_eq!(sent.pop().as_deref(), Some(CLOSE));
    assert_eq!(sent, COOKIE_COMMANDS);
    assert!(slot.is_none());
}

/// 清没清成，临时起的那个都要关：留着它会一直占着资料目录。
#[tokio::test]
async fn the_hidden_chrome_is_closed_even_when_clearing_fails() {
    let (cdp, seen) = connection(keeps_a_cookie);
    let hidden = chrome(EXITS_AT_ONCE, cdp);
    let starts = Cell::new(0);
    let mut slot = None;
    let cleared = clear_in(&mut slot, COOKIES, || start_counted(&starts, hidden)).await;
    assert!(cleared.is_err());
    assert_eq!(methods(&seen).pop().as_deref(), Some(CLOSE));
    assert!(slot.is_none());
}

/// 槽里那个已经断开了（用户关了窗口）：不在它身上清，收掉它，另起一个不带窗口的。
#[tokio::test]
async fn a_chrome_whose_window_was_closed_is_replaced_by_a_hidden_one() {
    let (old_cdp, old_seen) = connection(healthy);
    old_cdp.mark_closed();
    let mut slot = Some(chrome(STAYS_OPEN, old_cdp));
    let (cdp, seen) = connection(healthy);
    let hidden = chrome(EXITS_AT_ONCE, cdp);
    let starts = Cell::new(0);
    clear_in(&mut slot, COOKIES, || start_counted(&starts, hidden))
        .await
        .expect("cleared");
    assert_eq!(starts.get(), 1);
    assert!(methods(&old_seen).is_empty());
    assert_eq!(methods(&seen).pop().as_deref(), Some(CLOSE));
    assert!(slot.is_none());
}
