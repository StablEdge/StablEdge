//! Provider 侧的续传游标，由宿主保管。
//!
//! 有些渠道的"已收到哪儿了"是 provider 自己发的一个不透明串（微信 iLink 的
//! `get_updates_buf` 就是），下一次拉取必须原样带回去。它有两个性质决定了它归宿主管：
//!
//! * **必须跨进程活下来。** 连接器每次重启都是全新内存；游标丢了要么漏消息，要么被重投
//!   一大批历史消息，两种都是用户能直接看见的故障。
//! * **连接器不写盘。** 这对进程里它是不可信的一半（见 [`super::attachments`]），让它自
//!   己存游标就等于给它开了一个可以任意写的文件。所以它只**上报**，落盘在这里。
//!
//! 存的是一份小 JSON，与 `user_config` 分开：游标每轮长轮询都可能变，而 `user_config`
//! 是整份配置一起重写的，混在一起会让一次普通的收消息也去改写渠道账号与权限档。
//!
//! # 会话句柄
//!
//! 另一份文件记每个会话"重启后仍然有效、主动发送又离不开"的那几个字段。钉钉单聊主动发要
//! 对方的员工 ID（`staff_id`），它只随入站消息来；只放内存的话，宿主一重启就得等对方再说
//! 一句，任务通知就发不出去。只记 [`durable_fields`] 列出的字段：会过期的句柄（钉钉的
//! `sessionWebhook`、微信的 `context_token`）存下来也没用，反而让人以为重启后还能发。
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

/// 单个游标的字符上限，与 `channel-v1/provider-state.schema.json` 同值。
const MAX_CURSOR_CHARS: usize = 8192;
/// 记住的账号数上限：删号后残留的条目不该无限增长。
const MAX_ENTRIES: usize = 64;
/// 记住的会话句柄数上限。
const MAX_PEER_HANDLES: usize = 512;

/// 一个会话重启后还能用的路由：`peer` 原样，`reply_target` 只留 [`durable_fields`]。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerHandle {
    pub peer: serde_json::Value,
    pub reply_target: serde_json::Value,
}

/// 这个渠道的 `reply_target` 里哪些字段长期有效、主动发送要用。
fn durable_fields(provider: &str) -> &'static [&'static str] {
    match provider {
        "dingtalk" => &["staff_id", "robot_code"],
        _ => &[],
    }
}

#[derive(Debug)]
pub struct ProviderStateStore {
    account_scope: Arc<crate::state::AccountScope>,
    bound_user_root: PathBuf,
    suspended: bool,
    path: PathBuf,
    /// `<provider>:<account_id>` → 游标。`BTreeMap` 让落盘内容稳定，便于人肉排查。
    cursors: BTreeMap<String, String>,
    peers_path: PathBuf,
    /// `<provider>:<account_id>:<peer_id>` → 会话句柄。
    peers: BTreeMap<String, PeerHandle>,
}

impl ProviderStateStore {
    pub fn load(account_scope: Arc<crate::state::AccountScope>) -> Self {
        let user_root = account_scope.snapshot().user_root;
        let (path, cursors) = load_from(&user_root);
        let (peers_path, peers) = load_peers_from(&user_root);
        Self {
            account_scope,
            bound_user_root: user_root,
            suspended: false,
            path,
            cursors,
            peers_path,
            peers,
        }
    }

    /// 切换协调器完成 `AccountScope::replace` 后调用：只从新账号目录重载，不把旧
    /// 账号内存中的游标带过去。
    pub fn rebind(&mut self) {
        let user_root = self.account_scope.snapshot().user_root;
        let (path, cursors) = load_from(&user_root);
        let (peers_path, peers) = load_peers_from(&user_root);
        self.bound_user_root = user_root;
        self.suspended = false;
        self.path = path;
        self.cursors = cursors;
        self.peers_path = peers_path;
        self.peers = peers;
    }

    /// teardown 阶段立即丢掉旧账号游标。此时 scope 尚未 replace，不能重载。
    pub fn clear_in_memory(&mut self) {
        self.cursors.clear();
        self.peers.clear();
        self.suspended = true;
    }

    /// 入站获准后记下这个会话的长期句柄；这个渠道没有长期字段、或内容没变时不写盘。
    pub fn remember_peer(
        &mut self,
        provider: &str,
        account_id: &str,
        peer: &serde_json::Value,
        reply_target: &serde_json::Value,
    ) {
        self.ensure_current_scope();
        let Some(peer_id) = peer.get("id").and_then(serde_json::Value::as_str) else {
            return;
        };
        if self.suspended {
            return;
        }
        let durable: serde_json::Map<String, serde_json::Value> = durable_fields(provider)
            .iter()
            .filter_map(|field| {
                let value = reply_target.get(*field)?;
                value
                    .as_str()
                    .is_some_and(|text| !text.is_empty())
                    .then(|| ((*field).to_owned(), value.clone()))
            })
            .collect();
        if durable.is_empty() {
            return;
        }
        let handle = PeerHandle {
            peer: peer.clone(),
            reply_target: serde_json::Value::Object(durable),
        };
        let key = peer_key(provider, account_id, peer_id);
        if self.peers.get(&key) == Some(&handle) {
            return;
        }
        if self.peers.len() >= MAX_PEER_HANDLES && !self.peers.contains_key(&key) {
            if let Some(first) = self.peers.keys().next().cloned() {
                self.peers.remove(&first);
            }
        }
        self.peers.insert(key, handle);
        self.persist_peers();
    }

    pub fn peer(&mut self, provider: &str, account_id: &str, peer_id: &str) -> Option<PeerHandle> {
        self.ensure_current_scope();
        if self.suspended {
            return None;
        }
        self.peers
            .get(&peer_key(provider, account_id, peer_id))
            .cloned()
    }

    fn ensure_current_scope(&mut self) {
        if self.account_scope.snapshot().user_root != self.bound_user_root {
            self.rebind();
        }
    }

    pub fn cursor(&mut self, provider: &str, account_id: &str) -> Option<&str> {
        self.ensure_current_scope();
        if self.suspended {
            return None;
        }
        self.cursors
            .get(&key(provider, account_id))
            .map(String::as_str)
    }

    /// 记下新游标并落盘；游标没变时不写盘（长轮询空转一轮也会上报一次）。
    ///
    /// 返回是否真的改变了。
    pub fn remember(&mut self, provider: &str, account_id: &str, cursor: &str) -> bool {
        self.ensure_current_scope();
        if self.suspended || cursor.is_empty() || cursor.len() > MAX_CURSOR_CHARS {
            // 空串在 iLink 的语义里是"不要覆盖"，超长的只可能是坏数据。
            return false;
        }
        let key = key(provider, account_id);
        if self.cursors.get(&key).is_some_and(|known| known == cursor) {
            return false;
        }
        if self.cursors.len() >= MAX_ENTRIES && !self.cursors.contains_key(&key) {
            // 删号不会来清这里，所以给一个上限；丢掉的那条最坏只是重放一次。
            if let Some(oldest) = self.cursors.keys().next().cloned() {
                self.cursors.remove(&oldest);
            }
        }
        self.cursors.insert(key, cursor.to_owned());
        self.persist();
        true
    }

    /// 删号时清掉它的游标，避免同名账号重新接入时续用一份陌生的进度。
    pub fn forget(&mut self, provider: &str, account_id: &str) {
        self.ensure_current_scope();
        if self.suspended {
            return;
        }
        if self.cursors.remove(&key(provider, account_id)).is_some() {
            self.persist();
        }
        let prefix = format!("{}:", key(provider, account_id));
        let before = self.peers.len();
        self.peers
            .retain(|existing, _| !existing.starts_with(&prefix));
        if self.peers.len() != before {
            self.persist_peers();
        }
    }

    fn persist_peers(&self) {
        let Ok(encoded) = serde_json::to_vec_pretty(&self.peers) else {
            return;
        };
        if let Some(parent) = self.peers_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        // 写失败只记日志：丢了最坏是重启后要等对方再发一条，回到改动前的样子。
        if let Err(error) = std::fs::write(&self.peers_path, encoded) {
            tracing::warn!(%error, "channel peer handles could not be persisted");
        }
    }

    fn persist(&self) {
        let Ok(encoded) = serde_json::to_vec_pretty(&self.cursors) else {
            return;
        };
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        // 写失败只记日志：游标丢了最坏是重放一批消息，不该拖垮正在跑的这一轮。
        if let Err(error) = std::fs::write(&self.path, encoded) {
            tracing::warn!(%error, "channel provider cursor could not be persisted");
        }
    }
}

fn load_from(user_root: &Path) -> (PathBuf, BTreeMap<String, String>) {
    let path = user_root
        .join(crate::state::paths::RUNTIME)
        .join("channel-state.json");
    let cursors = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<BTreeMap<String, String>>(&raw).ok())
        .unwrap_or_default();
    (path, cursors)
}

fn load_peers_from(user_root: &Path) -> (PathBuf, BTreeMap<String, PeerHandle>) {
    let path = user_root
        .join(crate::state::paths::RUNTIME)
        .join("channel-peers.json");
    let peers = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<BTreeMap<String, PeerHandle>>(&raw).ok())
        .unwrap_or_default();
    (path, peers)
}

fn key(provider: &str, account_id: &str) -> String {
    format!("{provider}:{account_id}")
}

fn peer_key(provider: &str, account_id: &str, peer_id: &str) -> String {
    format!("{provider}:{account_id}:{peer_id}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{AccountScope, AccountScopeSnapshot};
    use tempfile::tempdir;

    fn scope(user_root: &Path) -> Arc<AccountScope> {
        Arc::new(AccountScope::new(AccountScopeSnapshot {
            tenant_id: "tenant".into(),
            user_id: "user".into(),
            user_hash: "hash".into(),
            user_root: user_root.to_path_buf(),
            ..Default::default()
        }))
    }

    #[test]
    fn a_cursor_survives_a_restart() {
        let dir = tempdir().expect("tempdir");
        let account_scope = scope(dir.path());
        let mut store = ProviderStateStore::load(account_scope.clone());
        assert!(store.remember("wechat", "bot@im.bot", "cursor-1"));
        // 新进程只有磁盘：读不回来就等于每次重启都重放一批历史消息。
        let mut reloaded = ProviderStateStore::load(account_scope);
        assert_eq!(reloaded.cursor("wechat", "bot@im.bot"), Some("cursor-1"));
    }

    #[test]
    fn an_unchanged_cursor_does_not_rewrite_the_file() {
        let dir = tempdir().expect("tempdir");
        let mut store = ProviderStateStore::load(scope(dir.path()));
        assert!(store.remember("wechat", "a", "same"));
        // 长轮询每 35 秒回一次，多数时候游标没动；照写会把这份小文件写成热点。
        assert!(!store.remember("wechat", "a", "same"));
    }

    #[test]
    fn an_empty_cursor_never_overwrites_a_known_one() {
        // iLink 用空串表示"这次没有新进度"，当成真值存下去就等于把进度清零重放。
        let dir = tempdir().expect("tempdir");
        let mut store = ProviderStateStore::load(scope(dir.path()));
        store.remember("wechat", "a", "cursor-1");
        assert!(!store.remember("wechat", "a", ""));
        assert_eq!(store.cursor("wechat", "a"), Some("cursor-1"));
    }

    #[test]
    fn accounts_do_not_share_a_cursor() {
        let dir = tempdir().expect("tempdir");
        let mut store = ProviderStateStore::load(scope(dir.path()));
        store.remember("wechat", "a", "cursor-a");
        store.remember("wechat", "b", "cursor-b");
        store.remember("telegram", "a", "cursor-t");
        assert_eq!(store.cursor("wechat", "a"), Some("cursor-a"));
        assert_eq!(store.cursor("wechat", "b"), Some("cursor-b"));
        assert_eq!(store.cursor("telegram", "a"), Some("cursor-t"));
    }

    #[test]
    fn deleting_an_account_drops_its_progress() {
        let dir = tempdir().expect("tempdir");
        let account_scope = scope(dir.path());
        let mut store = ProviderStateStore::load(account_scope.clone());
        store.remember("wechat", "a", "cursor-a");
        store.forget("wechat", "a");
        let mut reloaded = ProviderStateStore::load(account_scope);
        assert_eq!(reloaded.cursor("wechat", "a"), None);
    }

    fn dm() -> serde_json::Value {
        serde_json::json!({"type": "dm", "id": "cid-1"})
    }

    #[test]
    fn a_dingtalk_staff_id_survives_a_restart_without_the_short_lived_fields() {
        let dir = tempdir().expect("tempdir");
        let account_scope = scope(dir.path());
        let mut store = ProviderStateStore::load(account_scope.clone());
        store.remember_peer(
            "dingtalk",
            "client",
            &dm(),
            &serde_json::json!({"message_id": "m-1", "staff_id": "staff-1", "robot_code": "robot"}),
        );
        // 单聊主动发要员工 ID；重启后只剩磁盘，读不回来就得等对方再说一句。
        let mut reloaded = ProviderStateStore::load(account_scope);
        let handle = reloaded
            .peer("dingtalk", "client", "cid-1")
            .expect("handle");
        assert_eq!(handle.peer, dm());
        assert_eq!(
            handle.reply_target,
            serde_json::json!({"staff_id": "staff-1", "robot_code": "robot"})
        );
    }

    #[test]
    fn providers_without_long_lived_handles_store_nothing() {
        // 微信的 context_token 会过期：存下来只会让人以为重启后还能发。
        let dir = tempdir().expect("tempdir");
        let mut store = ProviderStateStore::load(scope(dir.path()));
        store.remember_peer(
            "wechat",
            "bot",
            &dm(),
            &serde_json::json!({"context_token": "t"}),
        );
        assert!(store.peer("wechat", "bot", "cid-1").is_none());
        assert!(!dir
            .path()
            .join(crate::state::paths::RUNTIME)
            .join("channel-peers.json")
            .exists());
    }

    #[test]
    fn deleting_an_account_drops_its_peer_handles_only() {
        let dir = tempdir().expect("tempdir");
        let mut store = ProviderStateStore::load(scope(dir.path()));
        let target = serde_json::json!({"staff_id": "s"});
        store.remember_peer("dingtalk", "a", &dm(), &target);
        store.remember_peer("dingtalk", "b", &dm(), &target);
        store.forget("dingtalk", "a");
        assert!(store.peer("dingtalk", "a", "cid-1").is_none());
        assert!(store.peer("dingtalk", "b", "cid-1").is_some());
    }

    #[test]
    fn replacing_the_account_scope_reloads_only_the_new_accounts_cursor() {
        let first = tempdir().expect("first tempdir");
        let second = tempdir().expect("second tempdir");
        let account_scope = scope(first.path());
        let mut first_store = ProviderStateStore::load(account_scope.clone());
        first_store.remember("wechat", "a", "first-cursor");

        let second_scope = scope(second.path());
        let mut second_store = ProviderStateStore::load(second_scope);
        second_store.remember("wechat", "a", "second-cursor");

        first_store.clear_in_memory();
        assert_eq!(first_store.cursor("wechat", "a"), None);
        assert!(!first_store.remember("wechat", "a", "late-old-cursor"));

        account_scope.replace(AccountScopeSnapshot {
            tenant_id: "tenant-2".into(),
            user_id: "user-2".into(),
            user_hash: "hash-2".into(),
            user_root: second.path().to_path_buf(),
            ..Default::default()
        });

        assert_eq!(first_store.cursor("wechat", "a"), Some("second-cursor"));
    }
}
