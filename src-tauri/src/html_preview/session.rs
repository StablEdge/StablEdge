//! 预览会话表：令牌 → 根目录（入口文件所在目录）+ 联网档位。
//!
//! 令牌是 32 字节 CSPRNG，页面只看得到令牌，看不到绝对路径。表是进程级的：
//! 闲置超过 [`SESSION_IDLE_TTL`] 作废，超过 [`MAX_SESSIONS`] 淘汰最久没用的，
//! iframe 卸载时前端主动关闭，换账号时整表清空。

#[cfg(any(test, feature = "gui"))]
use super::constants::MAX_SESSIONS;
use super::constants::{SESSION_IDLE_TTL, TOKEN_BYTES};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

/// 联网档位。任何一档都不放行 `http:`、本机地址与 IPC。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum HtmlPreviewNetwork {
    /// 只用本目录的文件。
    Offline,
    /// 脚本、样式、字体、图片、音视频可从 `https:` 加载；`fetch` / XHR / WebSocket 只许本目录。
    Resources,
    /// 在「仅加载资源」之上，再放开 `fetch` / WebSocket 到 `https:` / `wss:`。
    Full,
}

/// 一个预览会话。`root` 已 canonicalize 且去掉 `\\?\`。入口文件不单独记：页面可以链到
/// 同目录的其它页面，范围按目录算。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PreviewSession {
    pub root: PathBuf,
    /// 打开时文件通过了 `fs_guard`：之后每次请求都要再过一遍 `fs_guard`。
    /// 为假（工作区外、用户亲手打开的文件）时只做根目录、受保护目录与类型校验。
    pub guarded: bool,
    pub network: HtmlPreviewNetwork,
}

struct Entry {
    session: PreviewSession,
    last_used: Instant,
}

/// 会话表 + 预览端口号（端口在 Security Gateway 绑定成功后写入）。
pub(crate) struct SessionStore {
    entries: Mutex<HashMap<String, Entry>>,
    port: AtomicU16,
}

impl Default for SessionStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionStore {
    pub(crate) fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            port: AtomicU16::new(0),
        }
    }

    pub(crate) fn set_port(&self, port: u16) {
        self.port.store(port, Ordering::Release);
    }

    /// 预览端口；还没绑好时为 `None`。
    pub(crate) fn port(&self) -> Option<u16> {
        match self.port.load(Ordering::Acquire) {
            0 => None,
            port => Some(port),
        }
    }

    /// 登记会话，返回新令牌。
    #[cfg(any(test, feature = "gui"))]
    pub(crate) fn insert(&self, session: PreviewSession) -> String {
        self.insert_at(session, Instant::now())
    }

    #[cfg(any(test, feature = "gui"))]
    pub(crate) fn insert_at(&self, session: PreviewSession, now: Instant) -> String {
        let token = new_token();
        let mut map = self.lock();
        map.retain(|_, entry| !expired(entry, now));
        while map.len() >= MAX_SESSIONS {
            let Some(oldest) = map
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(token, _)| token.clone())
            else {
                break;
            };
            map.remove(&oldest);
        }
        map.insert(
            token.clone(),
            Entry {
                session,
                last_used: now,
            },
        );
        token
    }

    /// 取会话并续期；令牌格式不对、不存在或已过期都返回 `None`。
    pub(crate) fn get(&self, token: &str) -> Option<PreviewSession> {
        self.get_at(token, Instant::now())
    }

    pub(crate) fn get_at(&self, token: &str, now: Instant) -> Option<PreviewSession> {
        if !is_token(token) {
            return None;
        }
        let mut map = self.lock();
        let entry = map.get_mut(token)?;
        if expired(entry, now) {
            map.remove(token);
            return None;
        }
        entry.last_used = now;
        Some(entry.session.clone())
    }

    /// 关闭会话；令牌本来就不存在时返回 `false`（幂等）。
    #[cfg(any(test, feature = "gui"))]
    pub(crate) fn remove(&self, token: &str) -> bool {
        self.lock().remove(token).is_some()
    }

    /// 换账号时整表清空：旧账号打开的页面立刻失效。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub(crate) fn clear(&self) {
        self.lock().clear();
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.lock().len()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        // 表里只有纯数据，持锁线程 panic 也不会留下半改的状态。
        self.entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn expired(entry: &Entry, now: Instant) -> bool {
    now.saturating_duration_since(entry.last_used) > SESSION_IDLE_TTL
}

/// 进程级会话表。
pub(crate) fn sessions() -> &'static SessionStore {
    static STORE: OnceLock<SessionStore> = OnceLock::new();
    STORE.get_or_init(SessionStore::new)
}

#[cfg(any(test, feature = "gui"))]
fn new_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; TOKEN_BYTES];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 令牌只能是 [`TOKEN_BYTES`] × 2 个小写 hex。
pub(crate) fn is_token(raw: &str) -> bool {
    raw.len() == TOKEN_BYTES * 2
        && raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
