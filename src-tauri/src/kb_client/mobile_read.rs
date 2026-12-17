//! 七个只读帧（`docs/手机随行配对方案.md` §6.18），逐帧照抄前端 `bridgeKb.ts` 的处理函数。
//! 这里只做参数校验与装配；登录判断、未知帧与失败映射在 [`super::KbClient::kb_read`]。

use super::api;
use super::codes::{
    KB_DOC, KB_DOCS, KB_ENTRIES, KB_FIND, KB_LIST, KB_SEARCH, KB_TEXTKB, MSG_NOT_TEXT_DOCUMENT,
    MSG_OFFSET_OUT_OF_RANGE, MSG_UNSUPPORTED,
};
use super::constants::{
    DEFAULT_DOC_OFFSET, FIRST_PAGE, HEADING_PATH_SEPARATOR, KIND_DOC, SEARCH_PAGE_SIZE,
};
use super::error::{KbError, KbErrorKind};
use super::frame::{
    given, integer_at_least, paging, parse, DocFrame, DocsFrame, FindFrame, ListFrame, SearchFrame,
    TextKbFrame,
};
use super::http::StorageHttp;
use super::index::{all_doc_index, doc_index, DocIndexCache, Owner};
use super::read_types::{
    list_item, KbDocBody, KbDocItem, KbDocsBody, KbEntriesBody, KbEntry, KbListBody, KbSearchBody,
    KbSearchHit, KbTextKb, KbTextKbBody,
};
use super::text::{doc_page, js_trim, plain_snippet};
use super::textkb::{find_container, list_kb_documents, list_knowledge_bases, load_index_statuses};
use super::tree::{entry_counts, entry_tree, kb_doc_counts};
use futures_util::future::join_all;
use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::Arc;

/// 回执 body 转成 `Value`（写帧共用）。
pub(crate) fn reply(body: impl Serialize) -> Result<Value, KbError> {
    serde_json::to_value(body).map_err(|_| KbError::new(KbErrorKind::Internal, None))
}

pub(crate) async fn read_frame(
    http: &StorageHttp,
    cache: &DocIndexCache,
    kind: &str,
    body: &Value,
) -> Result<Value, KbError> {
    match kind {
        KB_ENTRIES => entries(http).await,
        KB_LIST => list(http, parse(body)).await,
        KB_TEXTKB => text_kb(http, parse(body)).await,
        KB_DOCS => docs(http, parse(body)).await,
        KB_DOC => doc(http, parse(body)).await,
        KB_SEARCH => search(http, cache, parse(body)).await,
        KB_FIND => find(http, parse(body)).await,
        _ => Err(KbError::bad_request(MSG_UNSUPPORTED)),
    }
}

/// 单个入口查不到（无权限等）时数目为 `null`，不影响其他入口。
async fn counts_of(http: &StorageHttp, entry_uuid: &str) -> (Option<usize>, Option<usize>, bool) {
    match entry_tree(http, entry_uuid).await {
        Ok(tree) => {
            let (items, kbs) = entry_counts(&tree);
            (Some(items), Some(kbs), tree.truncated)
        }
        Err(_) => (None, None, false),
    }
}

async fn entries(http: &StorageHttp) -> Result<Value, KbError> {
    let mut folders = api::list_folders(http).await?;
    folders.sort_by(|a, b| {
        a.sort_order
            .partial_cmp(&b.sort_order)
            .unwrap_or(Ordering::Equal)
    });
    let counts = join_all(folders.iter().map(|item| counts_of(http, &item.uuid))).await;
    let entries = folders
        .into_iter()
        .zip(counts)
        .map(|(item, (items, kbs, truncated))| KbEntry {
            uuid: item.uuid,
            name: item.name,
            folder_code: item.folder_code,
            folder_scope: item.folder_scope,
            item_count: items,
            textkb_count: kbs,
            count_truncated: truncated,
        })
        .collect();
    reply(KbEntriesBody { entries })
}

async fn list(http: &StorageHttp, frame: ListFrame) -> Result<Value, KbError> {
    let Some((page, size)) = paging(&frame.page, &frame.page_size) else {
        return Err(KbError::invalid_frame());
    };
    if frame.parent_uuid.is_empty() {
        return Err(KbError::invalid_frame());
    }
    let result = api::list_objects(http, &frame.parent_uuid, page, size, None, None).await?;
    reply(KbListBody {
        items: result.items.into_iter().map(list_item).collect(),
        total: result.total,
    })
}

async fn text_kb(http: &StorageHttp, frame: TextKbFrame) -> Result<Value, KbError> {
    let entry = frame.entry_uuid.as_str();
    if entry.is_empty() {
        return Err(KbError::invalid_frame());
    }
    let Some(container) = find_container(http, entry).await? else {
        return reply(KbTextKbBody {
            container_uuid: None,
            kbs: Vec::new(),
        });
    };
    let counts = async {
        entry_tree(http, entry)
            .await
            .map(|tree| kb_doc_counts(&tree))
            .unwrap_or_default()
    };
    let (kbs, counts) = futures_util::join!(list_knowledge_bases(http, &container.uuid), counts);
    let kbs = kbs?
        .into_iter()
        .map(|kb| KbTextKb {
            doc_count: counts.get(&kb.uuid).copied(),
            uuid: kb.uuid,
            name: kb.name,
        })
        .collect();
    reply(KbTextKbBody {
        container_uuid: Some(container.uuid),
        kbs,
    })
}

/// 第 `page` 页（从 1 起）在全量里的起点，溢出时落到末尾之后。
fn page_start(page: u64, size: u64) -> usize {
    usize::try_from((page - FIRST_PAGE).saturating_mul(size)).unwrap_or(usize::MAX)
}

async fn docs(http: &StorageHttp, frame: DocsFrame) -> Result<Value, KbError> {
    let Some((page, size)) = paging(&frame.page, &frame.page_size) else {
        return Err(KbError::invalid_frame());
    };
    if frame.kb_uuid.is_empty() {
        return Err(KbError::invalid_frame());
    }
    let listing = list_kb_documents(http, &frame.kb_uuid).await?;
    let take = usize::try_from(size).unwrap_or(usize::MAX);
    let slice: Vec<_> = listing
        .items
        .into_iter()
        .skip(page_start(page, size))
        .take(take)
        .collect();
    // 索引状态只能按入口查；手机不给入口时为 null。
    let mut statuses = match given(&frame.entry_uuid) {
        Some(entry) => {
            let uuids: Vec<&str> = slice.iter().map(|doc| doc.uuid.as_str()).collect();
            load_index_statuses(http, entry, &uuids).await?
        }
        None => HashMap::new(),
    };
    let items = slice
        .into_iter()
        .map(|doc| KbDocItem {
            index_status: statuses.remove(&doc.uuid).flatten(),
            uuid: doc.uuid,
            name: doc.name,
            object_kind: doc.object_kind,
            size_bytes: doc.size_bytes,
            updated_at: doc.updated_at,
            can_write: doc.capabilities.can_update,
            can_delete: doc.capabilities.can_delete,
        })
        .collect();
    reply(KbDocsBody {
        items,
        total: listing.total,
    })
}

async fn doc(http: &StorageHttp, frame: DocFrame) -> Result<Value, KbError> {
    let offset = integer_at_least(&frame.offset, DEFAULT_DOC_OFFSET, DEFAULT_DOC_OFFSET);
    let (Some(offset), false) = (offset, frame.object_uuid.is_empty()) else {
        return Err(KbError::invalid_frame());
    };
    let detail = api::object_detail(http, &frame.object_uuid).await?;
    if detail.object_kind != KIND_DOC {
        return Err(KbError::bad_request(MSG_NOT_TEXT_DOCUMENT));
    }
    let markdown = api::document_markdown(http, &frame.object_uuid).await?;
    let units: Vec<u16> = markdown.encode_utf16().collect();
    let Some(start) = usize::try_from(offset).ok().filter(|at| *at <= units.len()) else {
        return Err(KbError::bad_request(MSG_OFFSET_OUT_OF_RANGE));
    };
    let (text, next) = doc_page(&units, start);
    reply(KbDocBody {
        name: detail.name,
        updated_at: detail.updated_at,
        can_write: detail.capabilities.can_update,
        markdown: text,
        offset,
        next_offset: next.map(|at| at as u64),
        total_chars: units.len() as u64,
    })
}

fn hit(owner: &Owner, path: String, highlight: &str) -> KbSearchHit {
    KbSearchHit {
        object_uuid: owner.doc_uuid.clone(),
        doc_name: owner.doc_name.clone(),
        kb_uuid: owner.kb_uuid.clone(),
        kb_name: owner.kb_name.clone(),
        path,
        snippet: plain_snippet(highlight),
    }
}

async fn search(
    http: &StorageHttp,
    cache: &DocIndexCache,
    frame: SearchFrame,
) -> Result<Value, KbError> {
    let query = js_trim(&frame.query);
    let page = integer_at_least(&frame.page, FIRST_PAGE, FIRST_PAGE);
    let (Some(page), false) = (page, query.is_empty()) else {
        return Err(KbError::invalid_frame());
    };
    let entry = given(&frame.entry_uuid);
    let scope = given(&frame.kb_uuid);
    // 不给入口就查全部可见入口（手机最上方的搜索框）。
    let index = match entry {
        Some(entry) => doc_index(http, cache, entry).await?,
        None => Arc::new(all_doc_index(http, cache).await?),
    };
    let owned = |uuid: &str| {
        index
            .get(uuid)
            .filter(|owner| scope.is_none_or(|kb| owner.kb_uuid == kb))
    };
    let (doc_hits, block_hits) = futures_util::join!(
        api::search_documents(http, query, entry, page, SEARCH_PAGE_SIZE),
        api::search_blocks(http, query, entry, page, SEARCH_PAGE_SIZE),
    );
    let (doc_hits, block_hits) = (doc_hits?, block_hits?);
    let mut items: Vec<KbSearchHit> = doc_hits
        .items
        .iter()
        .filter_map(|item| {
            Some(hit(
                owned(&item.object_uuid)?,
                String::new(),
                &item.highlight,
            ))
        })
        .collect();
    items.extend(block_hits.items.iter().filter_map(|item| {
        let path = item.heading_path.join(HEADING_PATH_SEPARATOR);
        Some(hit(owned(&item.object_uuid)?, path, &item.highlight))
    }));
    let reached = page.saturating_mul(SEARCH_PAGE_SIZE);
    reply(KbSearchBody {
        items,
        has_more: reached < doc_hits.total || reached < block_hits.total,
    })
}

/// 云盘按文件名搜（Storage API §5.7），只返回文件；不给 parent 就在全部可见范围里搜。
async fn find(http: &StorageHttp, frame: FindFrame) -> Result<Value, KbError> {
    let query = js_trim(&frame.query);
    let Some((page, size)) = paging(&frame.page, &frame.page_size) else {
        return Err(KbError::invalid_frame());
    };
    if query.is_empty() {
        return Err(KbError::invalid_frame());
    }
    let parent = given(&frame.parent_uuid);
    let result = api::search_names(http, query, parent, page, size).await?;
    reply(KbListBody {
        items: result.items.into_iter().map(list_item).collect(),
        total: result.total,
    })
}
