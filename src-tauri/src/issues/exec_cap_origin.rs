//! 审批卡的「发起方」标注：Agent 发起需要本人确认的动作（如 Skill 安装 commit）时，卡片上写明
//! 是不是外部任务会话发起的。只改展示，不改任何放行逻辑。
//!
//! 判定只由宿主推导（[`super::exec_cap::derive_for`]，与执行封顶、secret_env 跳过同一口径），
//! 不取工具参数、不取模型给的任何字段：
//! - [`Derived::Free`] → 不标；
//! - [`Derived::Capped`]（含已放开、查不清）→ 标「外部任务会话发起」；
//! - 链上第一条外部任务查得到 → 带它的标题与来源链接（链接只留 http / https）；查不到 → 只标不带标题。
//!
//! 判定中断（调用方 `spawn_blocking` 失败）同样按外部标注：[`SessionOrigin::external_unknown`]。

use super::exec_cap::derive_for;
use super::exec_cap_derive::Derived;
use rusqlite::Connection;
use serde::Serialize;
use std::path::Path;

/// 标题最多保留的字符数（展示用，超出截断）。
pub const ORIGIN_TITLE_MAX_CHARS: usize = 200;
/// 链接最多保留的字节数；超出视为不可信，丢掉。
pub const ORIGIN_LINK_MAX_BYTES: usize = 2048;
/// 允许展示的链接协议。
const ORIGIN_LINK_SCHEMES: [&str; 2] = ["http", "https"];

/// 会话发起方（给 sidecar 拼审批卡用）。`external = false` 时其余字段一律为空。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SessionOrigin {
    pub external: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub issue_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub issue_link: Option<String>,
}

impl SessionOrigin {
    /// 查不清 / 查询失败：标外部，不带标题与链接（fail closed）。
    pub fn external_unknown() -> Self {
        Self {
            external: true,
            ..Self::default()
        }
    }
}

/// 外部任务的展示信息：`(标题, 来源链接)`。
pub type IssueDisplay = (String, Option<String>);

/// 推导结果 → 发起方。`lookup` 按任务 id 取标题与链接，取不到返回 `None`（按查询失败处理）。
pub fn origin_from(
    found: &Derived,
    lookup: impl FnOnce(&str) -> Option<IssueDisplay>,
) -> SessionOrigin {
    let issue_id = match found {
        Derived::Free => return SessionOrigin::default(),
        Derived::Capped { issue_id, .. } => issue_id.as_deref(),
    };
    let Some((title, link)) = issue_id.and_then(lookup) else {
        return SessionOrigin::external_unknown();
    };
    SessionOrigin {
        external: true,
        issue_title: clean_title(&title),
        issue_link: link.as_deref().and_then(safe_link),
    }
}

/// 在打开的任务库上取标题与来源链接；查询出错或不存在返回 `None`。
pub fn issue_display_on(conn: &Connection, issue_id: &str, now: i64) -> Option<IssueDisplay> {
    match super::rows::find(conn, issue_id, now) {
        Ok(Some(row)) => Some((row.record.title, row.record.source_link)),
        Ok(None) => None,
        Err(error) => {
            tracing::warn!(code = error.code, "issue origin lookup failed");
            None
        }
    }
}

/// 生产入口：推导（走 [`super::exec_cap_cache`] 短缓存）+ 取展示信息（实时查库）。
pub fn origin_blocking(user_root: &Path, thread: Option<&str>) -> SessionOrigin {
    let found = derive_for(user_root, thread);
    origin_from(&found, |issue_id| {
        let conn = super::service::open(user_root).ok()?;
        issue_display_on(&conn, issue_id, super::store::now_ms())
    })
}

/// 标题去首尾空白、去控制字符、截断；空串返回 `None`。
pub fn clean_title(title: &str) -> Option<String> {
    let cleaned: String = title
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(ORIGIN_TITLE_MAX_CHARS)
        .collect();
    (!cleaned.is_empty()).then_some(cleaned)
}

/// 只留 http / https 的绝对链接（解析后规范化输出）；其余返回 `None`。
pub fn safe_link(link: &str) -> Option<String> {
    let link = link.trim();
    if link.is_empty() || link.len() > ORIGIN_LINK_MAX_BYTES {
        return None;
    }
    let parsed = url::Url::parse(link).ok()?;
    if !ORIGIN_LINK_SCHEMES.contains(&parsed.scheme()) || parsed.host_str().is_none() {
        return None;
    }
    Some(parsed.to_string())
}
