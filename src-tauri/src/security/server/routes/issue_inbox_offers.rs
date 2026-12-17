//! `/secure/issue/inbox` 的异步段：从 UB 收件箱读同事派来、还没接受的任务（[`super::issue_inbox`]）。
//! 和前端 `pendingOffersStore` 同一个数据源与筛选（`pendingOffersOf`）：任务状态是待接受、没撤回，
//! 同一条只留一次。翻页有上限；读不到或没读全时如实标在 `degraded` 上，不报错。
//!
//! StablEdge Me 没有同事派任务（经 UB 的 share，Q-604 乙）：[`fetch_offers`] 回空的 [`Offers`]，不算读不到。

#[cfg(not(feature = "me"))]
use crate::collab::share::protocol::{BOX_INBOX, PAGE_SIZE_MAX};
#[cfg(not(feature = "me"))]
use crate::collab::share::service as share_service;
#[cfg(not(feature = "me"))]
use crate::collab::share::types::ShareListRequest;
#[cfg(not(feature = "me"))]
use crate::collab::share::views::ShareListItem;
use crate::issues::agent_inbox::InboxOffer;
#[cfg(not(feature = "me"))]
use crate::issues::agent_inbox::{DEGRADED_COLLEAGUE_TASKS, DEGRADED_COLLEAGUE_TASKS_PARTIAL};
#[cfg(not(feature = "me"))]
use crate::issues::assigner_relation::Relation;
#[cfg(not(feature = "me"))]
use crate::issues::colleague::constants::status as colleague_status;
#[cfg(not(feature = "me"))]
use crate::issues::colleague::store::iso_ms;
#[cfg(not(feature = "me"))]
use crate::issues::pending_item::PendingOffer;

/// 收件箱最多翻这么多页（每页 [`PAGE_SIZE_MAX`] 条）；翻不完按 `colleague_tasks_partial` 报。
#[cfg(not(feature = "me"))]
pub const INBOX_MAX_PAGES: u32 = 20;
/// 解析不了派出时间时的取值（同前端 `timeMs`）。
#[cfg(not(feature = "me"))]
const UNPARSED_TIME_MS: i64 = 0;

/// 读到的待接受派任务；`degraded` 为读不到或没读全。
#[derive(Debug, Default)]
pub(crate) struct Offers {
    pub(crate) found: Vec<InboxOffer>,
    pub(crate) degraded: Option<&'static str>,
}

/// 列表项上 UB 实时算的派发关系；没带按「不知道」（接受后的默认值同样按不允许）。
#[cfg(not(feature = "me"))]
fn relation_of(item: &ShareListItem) -> Relation {
    match item
        .task
        .as_ref()
        .and_then(|task| task.assigner_relation.as_ref())
    {
        Some(found) if found.is_vertical_superior => Relation::Superior,
        Some(_) => Relation::NotSuperior,
        None => Relation::Unknown,
    }
}

/// 收件箱里待接受、没撤回的派任务（同前端 `pendingOffersOf`，同一条只留一次）。
#[cfg(not(feature = "me"))]
pub(crate) fn offers_of(items: &[ShareListItem]) -> Vec<InboxOffer> {
    let mut found: Vec<InboxOffer> = Vec::new();
    for item in items {
        let pending = item
            .task
            .as_ref()
            .is_some_and(|task| task.status == colleague_status::PENDING);
        let seen = found.iter().any(|f| f.offer.share_uuid == item.share_uuid);
        if !pending || item.revoked || seen {
            continue;
        }
        found.push(InboxOffer {
            offer: PendingOffer {
                share_uuid: item.share_uuid.clone(),
                title: item.title.clone(),
                assigner_uuid: item.sender.user_uuid.clone(),
                assigner_name: item.sender.display_name.clone(),
                created_at: iso_ms(Some(&item.created_at), UNPARSED_TIME_MS),
            },
            relation: relation_of(item),
        });
    }
    found
}

/// Me：没有同事派任务，也就没有待接受的。
#[cfg(feature = "me")]
pub(crate) async fn fetch_offers() -> Offers {
    Offers::default()
}

/// 按当前账号翻收件箱。个人版、租约过期、网络失败都按读不到处理。
#[cfg(not(feature = "me"))]
pub(crate) async fn fetch_offers() -> Offers {
    let unavailable = Offers {
        found: Vec::new(),
        degraded: Some(DEGRADED_COLLEAGUE_TASKS),
    };
    let Ok(app) = crate::host::context() else {
        return unavailable;
    };
    let state = app.state();
    let Ok((client, _me)) = share_service::open(state).await else {
        return unavailable;
    };
    let mut items = Vec::new();
    for page in 1..=INBOX_MAX_PAGES {
        let request = ShareListRequest {
            mailbox: BOX_INBOX.to_owned(),
            page,
            page_size: Some(PAGE_SIZE_MAX),
            counterpart_uuid: None,
        };
        let Ok(found) = client.list(&request).await else {
            return unavailable;
        };
        let read = u64::from(page) * u64::from(found.page_size.max(1));
        let done = found.items.is_empty() || read >= u64::from(found.total);
        items.extend(found.items);
        if done {
            return Offers {
                found: offers_of(&items),
                degraded: None,
            };
        }
    }
    Offers {
        found: offers_of(&items),
        degraded: Some(DEGRADED_COLLEAGUE_TASKS_PARTIAL),
    }
}
