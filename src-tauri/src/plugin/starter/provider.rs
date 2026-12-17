//! 动态示例卡：`starter_provider` 的内存缓存、刷新节流和 `starter.list` 返回值校验。
//!
//! 列表命令只读缓存、不等 Worker（方案 §4.3 第 5 条）：缓存过了刷新间隔就在后台拉一次，
//! 新结果下次列表时生效。失败、超时、返回不合规都保留上一次的缓存，并按 [`RETRY_BACKOFF`]
//! 退避重试（刚装好时 Worker 冷启动常超时，不能等满刷新间隔），档位用完回到正常间隔，
//! 免得插件本身坏了还反复拉它的 Worker。缓存只在内存里，
//! 按「账号 + 插件」分开；插件升级或界面语言变化时作废，安装、启停、授权变化时整条丢掉。

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Deserialize;

use super::resolve::DynamicStarterCards;
use crate::plugin::manifest::{
    chat_chip_ids, valid_starter_background, valid_starter_card_body, valid_starter_view,
    PluginManifest, PluginStarterCardContribution, PluginStarterCardView,
    PluginStarterProviderContribution, DEFAULT_STARTER_REFRESH_SECONDS, MAX_STARTER_CARDS,
    MIN_STARTER_REFRESH_SECONDS,
};

/// 动态卡里「查看」浮层的键名：先摘出来单独解析，写错只丢它。
const VIEW_FIELD: &str = "view";

/// `starter.list` 的超时（方案 R6）。
pub const STARTER_LIST_TIMEOUT: Duration = Duration::from_millis(1_500);
/// 返回体上限：3 张卡的文字上限加背景描述，64KB 足够。
pub const MAX_STARTER_LIST_RESPONSE_BYTES: usize = 64 * 1024;
/// 刷新任务异常没回来时，过了这段时间允许再发起一次，免得永远卡在「刷新中」。
const STUCK_REFRESH_AFTER: Duration = Duration::from_secs(30);
/// 第一次失败（超时、Worker 没起来、返回不合规）后多久可以重试。
const RETRY_FIRST_AFTER_FAILURE: Duration = Duration::from_secs(15);
/// 第二次连续失败后的重试等待。
const RETRY_SECOND_AFTER_FAILURE: Duration = Duration::from_secs(60);
/// 连续失败的退避档位：第 n 次失败后等第 n 档；档位用完按正常刷新间隔。
const RETRY_BACKOFF: [Duration; 2] = [RETRY_FIRST_AFTER_FAILURE, RETRY_SECOND_AFTER_FAILURE];

/// 连续失败 `failures` 次后要等多久再拉；不会比正常刷新间隔更长。
fn retry_delay(failures: u32, interval: Duration) -> Duration {
    let backoff = usize::try_from(failures)
        .ok()
        .and_then(|failures| failures.checked_sub(1))
        .and_then(|index| RETRY_BACKOFF.get(index).copied());
    backoff.map_or(interval, |delay| delay.min(interval))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct StarterListResponse {
    #[serde(default)]
    cards: Vec<serde_json::Value>,
    /// Unix 毫秒；过了这个时间宿主不再展示这批卡。
    #[serde(default)]
    expires_at: Option<i64>,
}

/// 刷新间隔：清单没写取默认值，写了也不低于下限（安装校验已拦，这里再兜一次）。
pub fn refresh_interval(provider: &PluginStarterProviderContribution) -> Duration {
    let seconds = provider
        .refresh_seconds
        .unwrap_or(DEFAULT_STARTER_REFRESH_SECONDS)
        .max(MIN_STARTER_REFRESH_SECONDS);
    Duration::from_secs(u64::from(seconds))
}

/// 一张动态卡：`view` 不参与整张卡的解析，形状不对（多字段、类型错）或不合规都只丢 `view`。
fn parse_card(
    mut value: serde_json::Value,
    manifest: &PluginManifest,
) -> Option<PluginStarterCardContribution> {
    let view = value
        .as_object_mut()
        .and_then(|object| object.remove(VIEW_FIELD));
    let mut card = serde_json::from_value::<PluginStarterCardContribution>(value).ok()?;
    card.view = view
        .and_then(|view| serde_json::from_value::<PluginStarterCardView>(view).ok())
        .filter(|view| valid_starter_view(view, manifest));
    Some(card)
}

/// 校验 `starter.list` 的返回。整体结构不对返回 `None`（保留旧缓存）；单张卡不合规只丢那张；
/// 卡片合规但背景不合规（如路径不在签名 `files` 里）只丢背景，`view` 同理。最多留 3 张。
pub fn parse_starter_list(
    result_json: &str,
    manifest: &PluginManifest,
) -> Option<DynamicStarterCards> {
    if result_json.len() > MAX_STARTER_LIST_RESPONSE_BYTES {
        return None;
    }
    let response: StarterListResponse = serde_json::from_str(result_json).ok()?;
    let worker_ids: HashSet<&str> = manifest
        .workers
        .iter()
        .map(|worker| worker.id.as_str())
        .collect();
    // insert 卡引用的包裹未声明时整张丢掉（同静态卡的安装规则）。
    let chip_ids = chat_chip_ids(manifest);
    let mut seen = HashSet::new();
    let cards =
        response
            .cards
            .into_iter()
            .filter_map(|value| parse_card(value, manifest))
            .filter(|card| valid_starter_card_body(card, &worker_ids, &chip_ids))
            .filter(|card| seen.insert(card.id.clone()))
            .map(|mut card| {
                if card.background.as_ref().is_some_and(|background| {
                    !valid_starter_background(background, &manifest.files)
                }) {
                    card.background = None;
                }
                card
            })
            .take(MAX_STARTER_CARDS)
            .collect();
    Some(DynamicStarterCards {
        cards,
        expires_at: response.expires_at.filter(|value| *value > 0),
    })
}

#[derive(Debug)]
struct Entry {
    version: String,
    locale: String,
    cards: DynamicStarterCards,
    /// 上一次发起拉取的时间；`None` 是还没拉过。
    attempted_at: Option<Instant>,
    refreshing: bool,
    /// 连续失败次数；成功一次归零，重试等待见 [`retry_delay`]。
    failures: u32,
}

impl Entry {
    fn matches(&self, version: &str, locale: &str) -> bool {
        self.version == version && self.locale == locale
    }
}

/// 进程内缓存。键是「账号 + 插件 id」，见 [`cache_key`]。
#[derive(Debug, Default)]
pub struct StarterCache {
    entries: Mutex<HashMap<String, Entry>>,
}

static GLOBAL: LazyLock<StarterCache> = LazyLock::new(StarterCache::default);

pub fn cache_key(user_scope: &str, plugin_id: &str) -> String {
    format!("{user_scope}\u{0}{plugin_id}")
}

impl StarterCache {
    pub fn global() -> &'static StarterCache {
        &GLOBAL
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Entry>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 本次列表能用的动态卡：版本、语言要对得上，且没过期。
    pub fn snapshot(
        &self,
        key: &str,
        version: &str,
        locale: &str,
        now_ms: i64,
    ) -> DynamicStarterCards {
        self.lock()
            .get(key)
            .filter(|entry| entry.matches(version, locale))
            .map(|entry| entry.cards.clone())
            .filter(|cards| {
                cards
                    .expires_at
                    .is_none_or(|expires_at| expires_at > now_ms)
            })
            .unwrap_or_default()
    }

    /// 当前快照，不比语言：打开「查看」浮层时按列表最近一次拉到的卡找，刷新后 `ref` 变了就用新的。
    /// 版本要对得上，且没过期。
    pub fn latest(&self, key: &str, version: &str, now_ms: i64) -> DynamicStarterCards {
        self.lock()
            .get(key)
            .filter(|entry| entry.version == version)
            .map(|entry| entry.cards.clone())
            .filter(|cards| {
                cards
                    .expires_at
                    .is_none_or(|expires_at| expires_at > now_ms)
            })
            .unwrap_or_default()
    }

    /// 该不该现在拉一次；返回 `true` 时调用方必须在结束后调 [`Self::finish_refresh`]。
    pub fn begin_refresh(
        &self,
        key: &str,
        version: &str,
        locale: &str,
        interval: Duration,
        now: Instant,
    ) -> bool {
        let mut entries = self.lock();
        let entry = entries.entry(key.to_owned()).or_insert_with(|| Entry {
            version: version.to_owned(),
            locale: locale.to_owned(),
            cards: DynamicStarterCards::default(),
            attempted_at: None,
            refreshing: false,
            failures: 0,
        });
        if !entry.matches(version, locale) {
            entry.version = version.to_owned();
            entry.locale = locale.to_owned();
            entry.cards = DynamicStarterCards::default();
            entry.attempted_at = None;
            entry.refreshing = false;
            entry.failures = 0;
        }
        let elapsed = entry
            .attempted_at
            .map(|attempted_at| now.saturating_duration_since(attempted_at));
        let due = match elapsed {
            None => true,
            Some(elapsed) if entry.refreshing => elapsed >= STUCK_REFRESH_AFTER,
            Some(elapsed) => elapsed >= retry_delay(entry.failures, interval),
        };
        if due {
            entry.attempted_at = Some(now);
            entry.refreshing = true;
        }
        due
    }

    /// `result` 为 `None`（失败、超时、不合规）时保留旧缓存。
    pub fn finish_refresh(
        &self,
        key: &str,
        version: &str,
        locale: &str,
        result: Option<DynamicStarterCards>,
    ) {
        let mut entries = self.lock();
        let Some(entry) = entries
            .get_mut(key)
            .filter(|entry| entry.matches(version, locale))
        else {
            return;
        };
        entry.refreshing = false;
        match result {
            Some(cards) => {
                entry.cards = cards;
                entry.failures = 0;
            }
            None => entry.failures = entry.failures.saturating_add(1),
        }
    }

    /// 插件安装、启停、升级、授权变化后丢掉它在各账号下的缓存，下次列表立即重拉。
    pub fn forget_plugin(&self, plugin_id: &str) {
        self.lock()
            .retain(|key, _| key.split_once('\u{0}').map(|(_, id)| id) != Some(plugin_id));
    }
}

#[cfg(test)]
#[path = "provider_tests.rs"]
mod tests;
