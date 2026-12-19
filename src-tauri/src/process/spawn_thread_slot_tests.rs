//! 会把线程弄没的用例。各用自己的槽位，不碰别的用例共用的那条专用线程：那条线程一没，
//! 别的用例经它启动的子进程会全部被结束。

use std::sync::Mutex;
use std::thread::ThreadId;

use super::linux::{submit_via, Job, Slot, SPAWN_THREAD_NAME};
use super::tests::identity_of;
use super::SpawnThreadError;

fn identity_in(slot: &Slot) -> (ThreadId, Option<String>) {
    identity_of(|job| submit_via(slot, job))
}

/// 线程万一没了：这一次报不可用，下一次重起一条，而不是从此一直失败。
#[test]
fn dead_thread_is_replaced_on_the_next_submit() {
    let (stale, inbox) = std::sync::mpsc::channel::<Job>();
    drop(inbox);
    let slot: Slot = Mutex::new(Some(stale));

    assert_eq!(
        submit_via(&slot, Box::new(|| {})),
        Err(SpawnThreadError::Unavailable)
    );
    assert_eq!(identity_in(&slot).1.as_deref(), Some(SPAWN_THREAD_NAME));
}

struct PanicsOnDrop;

impl Drop for PanicsOnDrop {
    fn drop(&mut self) {
        panic!("测试：panic 带出来的值析构时再 panic");
    }
}

#[test]
fn panic_payload_that_panics_on_drop_does_not_take_the_thread_down() {
    let slot: Slot = Mutex::new(None);
    let before = identity_in(&slot);
    submit_via(&slot, Box::new(|| std::panic::panic_any(PanicsOnDrop))).expect("submit");

    assert_eq!(identity_in(&slot), before);
}
