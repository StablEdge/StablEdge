//! `relay.ticket {url, rv_id, ticket}`：把中转会合信息推给在线手机（配对方案 §6.2）。
//!
//! 以前只在 `pair.accepted.relay` 里带。中转重新注册换了 `rv_id` 后（被作废、换地址），手机不重新扫码
//! 就再也拨不通中转；被作废的手机还会标记 relayRevoked 停拨。手机收到本帧会换上新会合信息并清掉该标记。
//!
//! - 每条连接上线后推一次（[`super::service::emit_devices_changed`] 叫醒）：手机离线期间换了 rv，
//!   连上局域网就能补上；
//! - 中转控制连接上线（`relay_state::report` 收到 Online）时，对 rv 变了的在线连接再推一次；
//! - 中转没注册上（[`super::relay_host::accepted_body`] 为 null）时不推；
//! - 叫醒后先等 [`SETTLE`]，让 `auth.ok` 和快照先到。同一条连接、同一个 rv 只推一次。
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde_json::Value;

use super::protocol::{types, Frame};
use super::relay_host::accepted_body;
use super::service::SERVICE;

/// 叫醒后等这么久再推。
const SETTLE: Duration = Duration::from_secs(1);

/// 设备 → 上次推送时的（连接编号，rv_id）。
type Sent = HashMap<String, (u64, String)>;

static SENT: LazyLock<Mutex<Sent>> = LazyLock::new(Mutex::default);

/// 在线连接或会合信息可能变了：稍后对需要的连接推一次。
pub(super) fn kick() {
    crate::runtime::spawn_background(async {
        tokio::time::sleep(SETTLE).await;
        flush();
    });
}

fn flush() {
    let candidates: Vec<(String, u64, Value)> = SERVICE
        .online_conns()
        .into_iter()
        .map(|(device, conn)| {
            let body = accepted_body(&device);
            (device, conn, body)
        })
        .collect();
    let due = {
        let mut sent = SENT.lock().unwrap_or_else(|e| e.into_inner());
        plan(&mut sent, &candidates)
    };
    for index in due {
        let (device, _, body) = &candidates[index];
        SERVICE.push(Some(device), &Frame::new(types::RELAY_TICKET, body.clone()));
    }
}

/// 对齐在线连接并挑出要推的（返回 `candidates` 下标）：下线的忘掉；没有会合信息的跳过；
/// 连接编号或 rv_id 和上次推的不同才推，并记下。
fn plan(sent: &mut Sent, candidates: &[(String, u64, Value)]) -> Vec<usize> {
    sent.retain(|device, (conn, _)| {
        candidates
            .iter()
            .any(|(online, online_conn, _)| online == device && online_conn == conn)
    });
    let mut due = Vec::new();
    for (index, (device, conn, body)) in candidates.iter().enumerate() {
        let Some(rv_id) = body.get("rv_id").and_then(Value::as_str) else {
            continue;
        };
        if sent
            .get(device)
            .is_some_and(|(last_conn, last_rv)| last_conn == conn && last_rv == rv_id)
        {
            continue;
        }
        sent.insert(device.clone(), (*conn, rv_id.to_owned()));
        due.push(index);
    }
    due
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn body(rv_id: &str) -> Value {
        json!({ "url": "wss://relay.example", "rv_id": rv_id, "ticket": "d:dev.0.mac" })
    }

    #[test]
    fn each_connection_gets_the_ticket_once_per_rv() {
        let mut sent = Sent::new();
        let online = vec![
            ("a".to_owned(), 1, body("r_1")),
            ("b".to_owned(), 2, body("r_1")),
        ];
        assert_eq!(plan(&mut sent, &online), vec![0, 1]);
        assert!(plan(&mut sent, &online).is_empty());

        // a 重连换了编号，b 不变：只推 a。
        let online = vec![
            ("a".to_owned(), 3, body("r_1")),
            ("b".to_owned(), 2, body("r_1")),
        ];
        assert_eq!(plan(&mut sent, &online), vec![0]);

        // 中转重新注册换了 rv：两台都推。
        let online = vec![
            ("a".to_owned(), 3, body("r_2")),
            ("b".to_owned(), 2, body("r_2")),
        ];
        assert_eq!(plan(&mut sent, &online), vec![0, 1]);
    }

    #[test]
    fn nothing_goes_out_without_a_registered_relay_and_offline_devices_are_forgotten() {
        let mut sent = Sent::new();
        let online = vec![("a".to_owned(), 1, Value::Null)];
        assert!(plan(&mut sent, &online).is_empty());
        assert!(sent.is_empty());

        let online = vec![("a".to_owned(), 1, body("r_1"))];
        assert_eq!(plan(&mut sent, &online), vec![0]);
        assert!(plan(&mut sent, &[]).is_empty());
        assert!(sent.is_empty());
        assert_eq!(plan(&mut sent, &online), vec![0]);
    }
}
