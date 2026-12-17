//! 审批票据与「本对话内允许」（§10.5）。全部在内存：重启 / 切账号即清空。
//!
//! 票据由宿主签发，绑定 `call_id + 规范名 + 参数` 的哈希，一次性、10 分钟过期；sidecar 拿着
//! 票据重发 call 时宿主重新计算哈希比对，参数被篡改就作废。

use super::constants::{APPROVAL_PENDING_MAX, APPROVAL_TTL};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Instant;

#[derive(Debug, Clone)]
struct Ticket {
    binding: String,
    thread_id: String,
    issued: Instant,
    choices: Vec<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Redeem {
    /// 票据有效；带签发时给出的可选项（用于校验用户选的选项是否被允许）。
    Valid {
        choices: Vec<&'static str>,
    },
    Unknown,
    Expired,
    Mismatch,
}

#[derive(Default)]
pub struct ApprovalStore {
    tickets: Mutex<HashMap<String, Ticket>>,
    /// (thread_id, server_id, 原始工具名)。
    thread_allowed: Mutex<HashSet<(String, String, String)>>,
}

/// 参数用 JCS 规范化后求哈希，键顺序不同的同一参数得到同一绑定。
pub fn binding_hash(call_id: &str, name: &str, arguments: &Value) -> String {
    let args = serde_jcs::to_vec(arguments).unwrap_or_else(|_| arguments.to_string().into_bytes());
    let mut bytes = Vec::with_capacity(call_id.len() + name.len() + args.len() + 2);
    bytes.extend_from_slice(call_id.as_bytes());
    bytes.push(0);
    bytes.extend_from_slice(name.as_bytes());
    bytes.push(0);
    bytes.extend_from_slice(&args);
    super::sha256_hex(&bytes)
}

impl ApprovalStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn purge(tickets: &mut HashMap<String, Ticket>, now: Instant) {
        tickets.retain(|_, ticket| now.duration_since(ticket.issued) < APPROVAL_TTL);
    }

    /// 签发票据；挂起数超上限时淘汰最老的一张。
    pub fn issue(&self, binding: String, thread_id: &str, choices: Vec<&'static str>) -> String {
        let now = Instant::now();
        let mut tickets = self.tickets.lock().expect("approval lock poisoned");
        Self::purge(&mut tickets, now);
        if tickets.len() >= APPROVAL_PENDING_MAX {
            if let Some(oldest) = tickets
                .iter()
                .min_by_key(|(_, ticket)| ticket.issued)
                .map(|(id, _)| id.clone())
            {
                tickets.remove(&oldest);
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        tickets.insert(
            id.clone(),
            Ticket {
                binding,
                thread_id: thread_id.to_owned(),
                issued: now,
                choices,
            },
        );
        id
    }

    /// 兑现（无论结果如何都作废）。
    pub fn redeem(&self, approval_id: &str, binding: &str, thread_id: &str) -> Redeem {
        let mut tickets = self.tickets.lock().expect("approval lock poisoned");
        let Some(ticket) = tickets.remove(approval_id) else {
            return Redeem::Unknown;
        };
        if ticket.issued.elapsed() >= APPROVAL_TTL {
            return Redeem::Expired;
        }
        if ticket.binding != binding || ticket.thread_id != thread_id {
            return Redeem::Mismatch;
        }
        Redeem::Valid {
            choices: ticket.choices,
        }
    }

    pub fn allow_in_thread(&self, thread_id: &str, server_id: &str, tool: &str) {
        self.thread_allowed
            .lock()
            .expect("approval lock poisoned")
            .insert((thread_id.to_owned(), server_id.to_owned(), tool.to_owned()));
    }

    pub fn thread_allows(&self, thread_id: &str, server_id: &str, tool: &str) -> bool {
        self.thread_allowed
            .lock()
            .expect("approval lock poisoned")
            .contains(&(thread_id.to_owned(), server_id.to_owned(), tool.to_owned()))
    }

    /// 服务器指纹变化 / 删除 / 撤销信任时清掉它在所有对话里的临时允许。
    pub fn forget_server(&self, server_id: &str) {
        self.thread_allowed
            .lock()
            .expect("approval lock poisoned")
            .retain(|(_, server, _)| server != server_id);
    }

    pub fn clear(&self) {
        self.tickets.lock().expect("approval lock poisoned").clear();
        self.thread_allowed
            .lock()
            .expect("approval lock poisoned")
            .clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ticket_is_one_shot_and_bound() {
        let store = ApprovalStore::new();
        let binding = binding_hash("c1", "mcp__a__b", &json!({"x": 1, "y": 2}));
        assert_eq!(
            binding,
            binding_hash("c1", "mcp__a__b", &json!({"y": 2, "x": 1}))
        );
        let id = store.issue(binding.clone(), "t", vec!["once"]);
        assert_eq!(
            store.redeem(&id, &binding, "t"),
            Redeem::Valid {
                choices: vec!["once"]
            }
        );
        assert_eq!(
            store.redeem(&id, &binding, "t"),
            Redeem::Unknown,
            "one shot"
        );
        let id = store.issue(binding.clone(), "t", vec!["once"]);
        let tampered = binding_hash("c1", "mcp__a__b", &json!({"x": 2}));
        assert_eq!(store.redeem(&id, &tampered, "t"), Redeem::Mismatch);
        let id = store.issue(binding.clone(), "t", vec!["once"]);
        assert_eq!(
            store.redeem(&id, &binding, "other-thread"),
            Redeem::Mismatch
        );
    }

    #[test]
    fn pending_tickets_are_capped() {
        let store = ApprovalStore::new();
        let first = store.issue("b".into(), "t", vec![]);
        for _ in 0..APPROVAL_PENDING_MAX {
            store.issue("b".into(), "t", vec![]);
        }
        assert_eq!(store.tickets.lock().unwrap().len(), APPROVAL_PENDING_MAX);
        assert_eq!(store.redeem(&first, "b", "t"), Redeem::Unknown);
    }

    #[test]
    fn thread_allowance_is_scoped() {
        let store = ApprovalStore::new();
        store.allow_in_thread("t1", "s", "tool");
        assert!(store.thread_allows("t1", "s", "tool"));
        assert!(
            !store.thread_allows("t2", "s", "tool"),
            "not inherited by other threads"
        );
        store.forget_server("s");
        assert!(!store.thread_allows("t1", "s", "tool"));
    }
}
