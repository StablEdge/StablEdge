//! 悬停提示的工作线程。explorer 的 UI 线程最多等 300 ms；同一时间只允许一个工作线程，
//! 上一个还没读完（比如卡在一块慢盘上）时新的悬停直接走通用提示，不叠线程。

use crate::budget::BudgetReader;
use crate::constants::{INFOTIP_TIMEOUT, INFOTIP_WORKER_NAME, READ_BUDGET_BYTES};
use crate::guard::guard_option;
use crate::locale::ui_locale;
use crate::module::ModuleRef;
use crate::path_filter::{is_remote_path, open_for_tip};
use crate::tip_text::compose;
use stabledge_theme_peek::read_summary;
use std::io::BufReader;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;

static WORKER_BUSY: AtomicBool = AtomicBool::new(false);

/// 工作线程结束（含 panic 展开）时释放「忙」标记。
struct BusyMark;

impl BusyMark {
    fn acquire() -> Option<Self> {
        WORKER_BUSY
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for BusyMark {
    fn drop(&mut self) {
        WORKER_BUSY.store(false, Ordering::Release);
    }
}

/// 读出悬停文本；不读、读不出、超时、已有工作线程都返回 `None`，由调用方回落到文件名。
pub fn tip_for(path: &str) -> Option<String> {
    // 网络路径在 UI 线程上就挡掉，连线程都不起。
    if is_remote_path(path) {
        return None;
    }
    let busy = BusyMark::acquire()?;
    // 线程活着期间持有模块引用，DllCanUnloadNow 返回 S_FALSE，DLL 不会被卸掉。
    // 线程函数返回到 std 收尾之间仍有几条指令在本模块里，但 COM 只在 DllCanUnloadNow
    // 返回 S_OK 之后再过一段卸载延迟才真正释放 DLL，这段窗口远小于延迟。
    let module = ModuleRef::new();
    let (sender, receiver) = mpsc::sync_channel(1);
    let owned_path = path.to_owned();
    let spawned = thread::Builder::new()
        .name(INFOTIP_WORKER_NAME.to_owned())
        .spawn(move || {
            let tip = guard_option(|| read_tip(&owned_path));
            // UI 线程已超时离开时接收端不在了，发送失败正常。
            let _ = sender.send(tip);
            drop(busy);
            drop(module);
        });
    // 起线程失败时闭包被丢弃，busy 和 module 随之释放。
    spawned.ok()?;
    receiver.recv_timeout(INFOTIP_TIMEOUT).ok().flatten()
}

/// 只读 manifest，不碰图片。
fn read_tip(path: &str) -> Option<String> {
    let file = open_for_tip(path).ok()?;
    let reader = BufReader::new(BudgetReader::new(file, READ_BUDGET_BYTES));
    let summary = read_summary(reader).ok()?;
    compose(&summary, &ui_locale())
}
