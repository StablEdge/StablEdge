//! Cookie 回写用的**注入快照**与比对规则（纯函数 + 按 thread 的内存存储）。
//!
//! 从用户内嵌浏览器读出 Cookie（随后注入 agent 浏览器）的那一刻，按 `(name, domain, path)`
//! 记下每条的值与属性（过期时间、HttpOnly、Secure、SameSite）。回写时只写两类：
//! - 快照里没有、用户侧此刻也没有的**新** Cookie；
//! - 值或属性和快照不同（agent 本轮改过）、且用户侧此刻仍等于快照的 Cookie。
//!
//! 其余一律不写：快照里有、agent 浏览器里没变的；用户侧在 agent 运行期间自己改过（或删掉）的，
//! 以用户为准；agent 删掉的（快照有、导出没有）不删用户侧；分区 Cookie 照旧跳过。
//! 没有快照（登录模式 off、读取失败、来源不可用）时调用方一律不回写。
//!
//! domain 原样参与键：`a.example`（host-only）与 `.a.example`（域 Cookie）是两条不同的 Cookie。
//! 快照只在宿主内存里，不落盘、不进日志；日志只记条数、name 与 domain。

use super::{cdp, source::CookieSource, CookieRecord};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

#[cfg(test)]
#[path = "snapshot_tests.rs"]
mod tests;

/// 过期时间比较的容差（秒）：两边经 CDP / WebView2 换算后可能差小数。
const EXPIRES_TOLERANCE_SECS: f64 = 1.0;
/// 未声明 SameSite 时 Chromium 按 Lax 处理，比较时视为同一值。
const SAME_SITE_DEFAULT: &str = "lax";
const ROOT_PATH: &str = "/";
/// 内存里最多保留多少个 thread 的快照；超出时丢掉最久没更新的。
const MAX_THREADS: usize = 64;

/// 快照键：`(name, domain, path)`，domain 保留前导点、转小写，path 按注入规则规范化。
pub type CookieKey = (String, String, String);

pub fn key_of(c: &CookieRecord) -> CookieKey {
    let path = if c.path.starts_with('/') {
        c.path.clone()
    } else {
        ROOT_PATH.to_string()
    };
    (c.name.clone(), c.domain.to_ascii_lowercase(), path)
}

/// domain 不以 `.` 开头即 host-only。
pub fn is_host_only(c: &CookieRecord) -> bool {
    !c.domain.starts_with('.')
}

fn same_site_norm(c: &CookieRecord) -> String {
    let raw = c.same_site.as_deref().unwrap_or(SAME_SITE_DEFAULT);
    raw.to_ascii_lowercase()
}

/// 值与属性是否相同（name / domain / path 已由键保证相同）。
pub fn same_state(a: &CookieRecord, b: &CookieRecord) -> bool {
    let expires_same = match (a.expires, b.expires) {
        (None, None) => true,
        (Some(x), Some(y)) => (x - y).abs() <= EXPIRES_TOLERANCE_SECS,
        _ => false,
    };
    a.value == b.value
        && a.http_only == b.http_only
        && a.secure == b.secure
        && expires_same
        && same_site_norm(a) == same_site_norm(b)
}

pub fn index(records: &[CookieRecord]) -> HashMap<CookieKey, CookieRecord> {
    records.iter().map(|c| (key_of(c), c.clone())).collect()
}

/// 一次回写的计数（不含值）。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct WriteBackStats {
    /// 快照里没有、用户侧也没有的新 Cookie（要写）。
    pub added: usize,
    /// agent 改过、用户侧仍等于快照（要写）。
    pub changed: usize,
    /// 和快照相同，或用户侧已经是同一个值（不写）。
    pub unchanged: usize,
    /// 用户侧在 agent 运行期间改过 / 删过 / 新建了同名 Cookie（以用户为准，不写）。
    pub user_changed: usize,
    /// 分区 Cookie（WebView2 接口写不了，不写）。
    pub partitioned: usize,
    /// 要写的条目里 host-only / 域 Cookie 各多少（诊断 `CreateCookie` 的 domain 形式）。
    pub host_only: usize,
    pub domain: usize,
    /// 要写的条目里，用户侧同时存在「同名同路径、domain 只差前导点」的另一条。
    pub host_domain_twins: usize,
}

/// 第一步只和快照比得出的候选：导出值与快照里的旧值（新 Cookie 为 `None`）。
pub struct Candidates {
    pub items: Vec<(CookieRecord, Option<CookieRecord>)>,
    pub stats: WriteBackStats,
}

/// 回写计划：要写的条目与计数。
pub struct WriteBackPlan {
    pub write: Vec<CookieRecord>,
    pub stats: WriteBackStats,
}

/// 第一步：和快照相同的、分区的直接排除（不必再读用户侧）。
pub fn against_snapshot(
    snapshot: &HashMap<CookieKey, CookieRecord>,
    exported: Vec<CookieRecord>,
) -> Candidates {
    let mut stats = WriteBackStats::default();
    let mut items = Vec::new();
    for c in exported {
        if c.partition_key.as_ref().is_some_and(|k| !k.is_null()) {
            stats.partitioned += 1;
            continue;
        }
        match snapshot.get(&key_of(&c)) {
            Some(s) if same_state(s, &c) => stats.unchanged += 1,
            snap => items.push((c, snap.cloned())),
        }
    }
    Candidates { items, stats }
}

fn twin_key(key: &CookieKey) -> CookieKey {
    let (name, domain, path) = key;
    let twin = match domain.strip_prefix('.') {
        Some(bare) => bare.to_string(),
        None => format!(".{domain}"),
    };
    (name.clone(), twin, path.clone())
}

/// 第二步：对照用户侧此刻的值得出真正要写的条目，计数并入第一步的计数。
pub fn against_user(candidates: Candidates, user_now: &[CookieRecord]) -> WriteBackPlan {
    let Candidates { items, mut stats } = candidates;
    let user = index(user_now);
    let mut write = Vec::new();
    for (agent, snap) in items {
        let key = key_of(&agent);
        let current = user.get(&key);
        if current.is_some_and(|u| same_state(u, &agent)) {
            stats.unchanged += 1;
            continue;
        }
        // 快照有：用户侧仍等于快照才写（用户改过、删过都以用户为准）；
        // 快照没有：用户侧也没有才写（用户自己新建了同名 Cookie 以用户为准）。
        let write_it = match (&snap, current) {
            (Some(s), Some(u)) => same_state(u, s),
            (None, None) => true,
            _ => false,
        };
        if !write_it {
            stats.user_changed += 1;
            continue;
        }
        if snap.is_some() {
            stats.changed += 1;
        } else {
            stats.added += 1;
        }
        if is_host_only(&agent) {
            stats.host_only += 1;
        } else {
            stats.domain += 1;
        }
        if user.contains_key(&twin_key(&key)) {
            stats.host_domain_twins += 1;
        }
        write.push(agent);
    }
    WriteBackPlan { write, stats }
}

/// 两步合一，只给单测用。正式回写（sharing/writeback.rs）分开调：第一步没有候选时
/// 就不去重读用户侧 Cookie。
#[cfg(test)]
pub fn plan_write_back(
    snapshot: &HashMap<CookieKey, CookieRecord>,
    exported: Vec<CookieRecord>,
    user_now: &[CookieRecord],
) -> WriteBackPlan {
    against_user(against_snapshot(snapshot, exported), user_now)
}

/// 一个 thread 的快照：读取用的来源与按键索引的 Cookie。
#[derive(Debug, Clone)]
pub struct ThreadSnapshot {
    pub source: CookieSource,
    pub cookies: HashMap<CookieKey, CookieRecord>,
    seq: u64,
}

#[derive(Default)]
struct Store {
    threads: HashMap<String, ThreadSnapshot>,
    seq: u64,
}

static SNAPSHOTS: LazyLock<Mutex<Store>> = LazyLock::new(Mutex::default);

fn store() -> MutexGuard<'static, Store> {
    SNAPSHOTS.lock().unwrap_or_else(PoisonError::into_inner)
}

fn profile_dir(source: &CookieSource) -> Option<&Path> {
    match source {
        CookieSource::Tab { profile, .. } => profile.as_deref(),
        CookieSource::Profile { data_dir } => Some(data_dir.as_path()),
        CookieSource::Unavailable { .. } => None,
    }
}

/// 来源背后是否同一个 Profile：标签与它身份的 Profile 目录算同一个。
pub fn same_profile(a: &CookieSource, b: &CookieSource) -> bool {
    match (profile_dir(a), profile_dir(b)) {
        (Some(x), Some(y)) => x == y,
        (None, None) => a == b,
        _ => false,
    }
}

/// 日志用的 Profile 名（身份目录名，不含路径）。
pub fn profile_name(source: &CookieSource) -> String {
    profile_dir(source)
        .and_then(Path::file_name)
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| source.kind().to_string())
}

/// 读取成功时记快照（读到 0 条也记，空快照）。同一 Profile 合并：同键以这次为准，旧键保留
/// （agent 浏览器里仍是当初注入的值）；换了 Profile 整份替换。
pub fn record(thread_id: &str, source: &CookieSource, records: &[CookieRecord]) {
    if matches!(source, CookieSource::Unavailable { .. }) {
        return;
    }
    let mut guard = store();
    guard.seq += 1;
    let seq = guard.seq;
    let merged = match guard.threads.get_mut(thread_id) {
        Some(snap) if same_profile(&snap.source, source) => {
            snap.cookies.extend(index(records));
            snap.source = source.clone();
            snap.seq = seq;
            true
        }
        _ => false,
    };
    if !merged {
        let cookies = index(records);
        let snap = ThreadSnapshot {
            source: source.clone(),
            cookies,
            seq,
        };
        guard.threads.insert(thread_id.to_string(), snap);
    }
    if guard.threads.len() > MAX_THREADS {
        let oldest = guard.threads.iter().min_by_key(|(_, s)| s.seq);
        if let Some(oldest) = oldest.map(|(k, _)| k.clone()) {
            guard.threads.remove(&oldest);
        }
    }
    let total = guard.threads.get(thread_id).map_or(0, |s| s.cookies.len());
    drop(guard);
    let sites = cdp::site_domains(records);
    tracing::info!(target: "stabledge::agent_browser", thread = thread_id, source = source.kind(), profile = %profile_name(source), read = records.len(), snapshot_total = total, merged, sites = ?sites, "embedded browser cookies read; import snapshot recorded");
}

/// 取 thread 的快照（克隆）。
pub fn get(thread_id: &str) -> Option<ThreadSnapshot> {
    store().threads.get(thread_id).cloned()
}

/// 回写成功后把写过的条目并进快照：此后两边相同，agent 再改才会再写。
pub fn note_written(thread_id: &str, written: &[CookieRecord]) {
    if let Some(snap) = store().threads.get_mut(thread_id) {
        snap.cookies.extend(index(written));
    }
}

/// 单测预置「内嵌浏览器读到的 Cookie」时记快照用的来源（默认身份的 Profile）。
#[cfg(test)]
pub fn test_source() -> CookieSource {
    let data_dir = std::path::PathBuf::from("test").join("default");
    CookieSource::Profile { data_dir }
}

/// 切换账号：旧账号的快照全部作废。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn forget_all() {
    store().threads.clear();
}
