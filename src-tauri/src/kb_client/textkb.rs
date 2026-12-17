//! 文本知识库的数据装配：入口 → 容器目录 → 知识库 → 文档（前端 `textKbData.ts`）。

use super::api::{self, Listing};
use super::api_write;
use super::constants::{
    FIRST_PAGE, KIND_DOC, KIND_FILE, KIND_FOLDER, MAX_DOCUMENT_PAGES, MAX_STATUS_PAGES,
    STORAGE_PAGE_SIZE, TEXT_KB_CONTAINER_NAME,
};
use super::error::KbError;
use super::http::StorageHttp;
use super::tree::{order_siblings, sibling_order, SiblingOrder};
use super::wire::StorageObject;
use std::collections::{HashMap, HashSet};

/// 逐页列一层对象，最多 `max_pages` 页。
pub(crate) async fn list_all_pages(
    http: &StorageHttp,
    parent_uuid: &str,
    max_pages: u64,
    object_kind: Option<&str>,
    name: Option<&str>,
) -> Result<(Vec<StorageObject>, bool), KbError> {
    let first = api::list_objects(
        http,
        parent_uuid,
        FIRST_PAGE,
        STORAGE_PAGE_SIZE,
        object_kind,
        name,
    )
    .await?;
    let total_pages = first.total.div_ceil(STORAGE_PAGE_SIZE);
    let last_page = total_pages.min(max_pages);
    let mut items = first.items;
    for page in (FIRST_PAGE + 1)..=last_page {
        let next = api::list_objects(
            http,
            parent_uuid,
            page,
            STORAGE_PAGE_SIZE,
            object_kind,
            name,
        )
        .await?;
        items.extend(next.items);
    }
    Ok((items, total_pages > max_pages))
}

/// 入口下的「文本知识库」容器目录；名称查询是模糊匹配，需精确比对。
pub(crate) async fn find_container(
    http: &StorageHttp,
    entry_uuid: &str,
) -> Result<Option<StorageObject>, KbError> {
    let (items, _) = list_all_pages(
        http,
        entry_uuid,
        MAX_STATUS_PAGES,
        Some(KIND_FOLDER),
        Some(TEXT_KB_CONTAINER_NAME),
    )
    .await?;
    Ok(items
        .into_iter()
        .find(|item| item.is_dir && item.name == TEXT_KB_CONTAINER_NAME))
}

/// 入口下的容器目录，没有就建一个；返回容器 uuid（前端 `ensureTextKbContainer`）。
pub(crate) async fn ensure_container(
    http: &StorageHttp,
    entry_uuid: &str,
) -> Result<String, KbError> {
    if let Some(existing) = find_container(http, entry_uuid).await? {
        return Ok(existing.uuid);
    }
    let created = api_write::create_folder(http, entry_uuid, TEXT_KB_CONTAINER_NAME).await?;
    Ok(created.uuid)
}

/// 某个目录下直接子节点的顺序。失败时退回兜底排序，不影响列表展示。
pub(crate) async fn load_sibling_order(http: &StorageHttp, parent_uuid: &str) -> SiblingOrder {
    match api::knowledge_tree(http, Some(parent_uuid)).await {
        Ok(tree) => sibling_order(&tree),
        Err(error) => {
            tracing::warn!(
                host_code = error.host_code(),
                "kb text kb: load sibling order failed"
            );
            SiblingOrder::new()
        }
    }
}

/// 知识库按 `op=tree` 的同级顺序排列。
pub(crate) async fn list_knowledge_bases(
    http: &StorageHttp,
    container_uuid: &str,
) -> Result<Vec<StorageObject>, KbError> {
    let (listed, order) = futures_util::join!(
        list_all_pages(
            http,
            container_uuid,
            MAX_DOCUMENT_PAGES,
            Some(KIND_FOLDER),
            None
        ),
        load_sibling_order(http, container_uuid),
    );
    let (items, _) = listed?;
    Ok(order_siblings(items, &order))
}

/// 原生文档与上传文件；目录忽略。
pub(crate) async fn list_kb_documents(
    http: &StorageHttp,
    kb_uuid: &str,
) -> Result<Listing<StorageObject>, KbError> {
    let (listed, order) = futures_util::join!(
        list_all_pages(http, kb_uuid, MAX_DOCUMENT_PAGES, None, None),
        load_sibling_order(http, kb_uuid),
    );
    let (items, _) = listed?;
    let documents: Vec<StorageObject> = items
        .into_iter()
        .filter(|item| item.object_kind == KIND_DOC || item.object_kind == KIND_FILE)
        .collect();
    let items = order_siblings(documents, &order);
    Ok(Listing {
        total: items.len() as u64,
        items,
    })
}

/// 索引状态：`objects` 列表不含 `index_status`，改用入口级 `op=list` 按 `object_uuid` 合并；
/// 找齐目标文档或翻到页数上限即停。
pub(crate) async fn load_index_statuses(
    http: &StorageHttp,
    entry_uuid: &str,
    object_uuids: &[&str],
) -> Result<HashMap<String, Option<String>>, KbError> {
    let wanted: HashSet<&str> = object_uuids.iter().copied().collect();
    let mut found = HashMap::new();
    let mut page = FIRST_PAGE;
    while page <= MAX_STATUS_PAGES && found.len() < wanted.len() {
        let result = api::list_documents(http, entry_uuid, page, STORAGE_PAGE_SIZE).await?;
        for item in result.items {
            if wanted.contains(item.object_uuid.as_str()) {
                found.insert(item.object_uuid, item.index_status);
            }
        }
        if page * STORAGE_PAGE_SIZE >= result.total {
            break;
        }
        page += 1;
    }
    Ok(found)
}
