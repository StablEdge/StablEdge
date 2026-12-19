//! 启动阶段：连上宿主、等它恢复上次的登录。连接在后台线程跑，进展送进主循环，
//! 前台照常画启动屏（`ui::splash`）。

use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::bridge::{self, Bridge, Fallback};
use crate::headless::connect::session_ready;
use crate::host_probe;
use crate::msg::{Msg, Phase, Startup};

/// 宿主没登录时最多等它恢复上次登录多久（恢复由图形版前端在后台做）。
pub const RESTORE_WAIT: Duration = Duration::from_secs(20);
/// 等恢复时多久查一次（登录页解开钥匙串后等恢复也用，见 `crate::login`）。
pub const RESTORE_POLL: Duration = Duration::from_millis(1000);
/// `auth.status` 没登录时宿主报的恢复进展（字段名与两个「不用再等」的取值）。
/// 老宿主没有这个字段；没有或是别的值（`pending`）都按「可能还在恢复」等。
pub const RESTORE_FIELD: &str = "restore";
pub const RESTORE_NOTHING: &str = "none";
pub const RESTORE_FAILED: &str = "failed";

/// 连上的桥、`hello` 应答、最新的登录状态，以及是不是等满了上限还没恢复上（登录页灰字用）。
pub struct Connected {
    pub bridge: Bridge,
    pub hello: Value,
    pub auth: Value,
    pub waited_restore: bool,
}

/// 连宿主并等登录恢复；每到一个阶段调一次 `phase`。失败时返回要送回主循环的那条进展。
fn connect_and_restore(fallback: Fallback, phase: impl Fn(Phase)) -> Result<Connected, Startup> {
    phase(Phase::Connecting);
    let (bridge, hello) = match fallback {
        // 旧版图形版占着锁：不起宿主，只等一小会儿桥；版本谈不拢的照旧给升级提示。
        Fallback::Occupied => host_probe::wait_for_occupied()
            .map_err(|hint| hint.map_or(Startup::OldGui, Startup::Failed))?,
        _ => bridge::connect(fallback, |_| phase(Phase::Starting)).map_err(Startup::Failed)?,
    };
    Ok(restore(bridge, hello, || phase(Phase::Restoring)))
}

/// 连上以后：宿主没登录、又可能还在恢复上次的登录时才等（最多 [`RESTORE_WAIT`]）；
/// 宿主说没有可恢复的会话或恢复已经失败，就不等（等着时变成这样也立即停）。
/// 开始等时调一次 `waiting`。启动和断线重连（`crate::reconnect`）都走这里。
pub fn restore(bridge: Bridge, hello: Value, waiting: impl FnOnce()) -> Connected {
    let mut auth = hello["auth"].clone();
    let mut waited_restore = false;
    if !restore_settled(&auth) {
        waiting();
        let deadline = Instant::now() + RESTORE_WAIT;
        waited_restore = loop {
            if Instant::now() >= deadline {
                break true;
            }
            std::thread::sleep(RESTORE_POLL);
            if let Some(now) = bridge::probe_auth() {
                let settled = restore_settled(&now);
                auth = now;
                if settled {
                    break false;
                }
            }
        };
    }
    Connected {
        bridge,
        hello,
        auth,
        waited_restore,
    }
}

/// 不用再等登录恢复了：已登录或宿主没有账号登录（Me），或宿主报了「没有可恢复的会话」/「恢复失败」。
fn restore_settled(auth: &Value) -> bool {
    session_ready(auth)
        || matches!(
            auth.get(RESTORE_FIELD).and_then(Value::as_str),
            Some(RESTORE_NOTHING | RESTORE_FAILED)
        )
}

/// 在后台连一次；结果以 [`Msg::Startup`] 送回主循环。
pub fn spawn_attempt(fallback: Fallback, tx: Sender<Msg>) {
    std::thread::spawn(move || {
        let progress = tx.clone();
        let update = match connect_and_restore(fallback, |p| {
            let _ = progress.send(Msg::Startup(Startup::Phase(p)));
        }) {
            Ok(connected) => Startup::Done(Box::new(connected)),
            Err(update) => update,
        };
        let _ = tx.send(Msg::Startup(update));
    });
}

#[cfg(test)]
#[path = "startup_tests.rs"]
mod tests;
