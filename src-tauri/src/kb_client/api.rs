//! Storage 只读端点与前置校验（Storage API §5.1、§5.5～§5.7、§5.11、§5.15）。
//! 请求字段顺序与前端 `storageApi.ts` / `storageDocumentsApi.ts` 一致；
//! 可选字段没有值时直接省略（请求体禁止 `null`，否则 422）。

use super::codes::{msg_bad_uuid, msg_query_length, msg_required};
use super::constants::{
    BLOCK_NODE_TYPES, CONTENT_PATH, DISPOSITION_INLINE, DOCUMENTS_PATH, FIELD_FOLDER_UUID,
    FIELD_OBJECT_UUID, FOLDERS_PATH, OBJECTS_PATH, OP_LIST, OP_SEARCH, OP_SEARCH_BLOCKS, OP_TREE,
    PATH_SEPARATOR, QUERY_MAX_UNITS, REPRESENTATION_ORIGINAL, SEARCH_PATH, UTF8_BOM, UUID_HEX_LEN,
};
use super::error::KbError;
use super::http::{Call, StorageHttp};
use super::wire::{
    BlockHit, DocumentItem, FolderEntry, KnowledgeTree, Page, SearchHit, StorageObject,
};
use serde::Serialize;

/// 分页结果，`total` 已按接口口径补齐。
pub(crate) struct Listing<T> {
    pub(crate) items: Vec<T>,
    pub(crate) total: u64,
}

impl<T> Page<T> {
    /// 对象列表：`total` 缺失为 0（前端 `listStorageObjects`）。
    fn objects(self) -> Listing<T> {
        Listing {
            total: self.total.unwrap_or_default(),
            items: self.items,
        }
    }

    /// 文档接口与按名搜索：`total` 缺失时取条数（前端 `normalizePage`、`bridgeKb.find`）。
    fn counted(self) -> Listing<T> {
        let fallback = self.items.len() as u64;
        Listing {
            total: self.total.unwrap_or(fallback),
            items: self.items,
        }
    }
}

// ── 前置校验（同 `storageDocumentsValidation.ts`） ──

pub(crate) fn assert_uuid(value: &str, field: &str) -> Result<(), KbError> {
    let valid = value.len() == UUID_HEX_LEN && value.bytes().all(|b| b.is_ascii_hexdigit());
    if valid {
        Ok(())
    } else {
        Err(KbError::bad_request(msg_bad_uuid(field)))
    }
}

pub(crate) fn assert_non_empty(value: &str, field: &str) -> Result<(), KbError> {
    if value.is_empty() {
        Err(KbError::bad_request(msg_required(field)))
    } else {
        Ok(())
    }
}

/// `q` 1～100 个 UTF-16 码元（前端按 `length` 计）；不 trim。
pub(crate) fn assert_query(q: &str) -> Result<(), KbError> {
    let units = q.encode_utf16().count();
    if units == 0 || units > QUERY_MAX_UNITS {
        return Err(KbError::bad_request(msg_query_length(QUERY_MAX_UNITS)));
    }
    Ok(())
}

// ── 请求结构 ──

#[derive(Serialize)]
struct ObjectsQuery<'a> {
    parent_uuid: &'a str,
    page: u64,
    page_size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    object_kind: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'a str>,
}

#[derive(Serialize)]
struct NameSearchQuery<'a> {
    name: &'a str,
    page: u64,
    page_size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_uuid: Option<&'a str>,
}

#[derive(Serialize)]
struct ContentQuery<'a> {
    object_uuid: &'a str,
    disposition: &'a str,
    representation: &'a str,
}

#[derive(Serialize)]
struct TreeBody<'a> {
    op: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder_uuid: Option<&'a str>,
}

#[derive(Serialize)]
struct ListBody<'a> {
    op: &'a str,
    folder_uuid: &'a str,
    page: u64,
    page_size: u64,
}

#[derive(Serialize)]
struct SearchBody<'a> {
    op: &'a str,
    q: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder_uuid: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    node_types: Option<&'a [&'a str]>,
    page: u64,
    page_size: u64,
}

pub(crate) fn object_path(uuid: &str) -> String {
    format!("{PATH_SEPARATOR}{uuid}")
}

fn documents(body: &impl Serialize) -> Call {
    Call::post(DOCUMENTS_PATH, body)
}

/// 只在提供时校验非空并透传（前端 `folderField`）。
fn folder_field(folder: Option<&str>) -> Result<Option<&str>, KbError> {
    if let Some(value) = folder {
        assert_non_empty(value, FIELD_FOLDER_UUID)?;
    }
    Ok(folder)
}

// ── 端点 ──

pub(crate) async fn list_folders(http: &StorageHttp) -> Result<Vec<FolderEntry>, KbError> {
    let page: Page<FolderEntry> = http.typed(Call::get(FOLDERS_PATH)).await?;
    Ok(page.items)
}

pub(crate) async fn list_objects(
    http: &StorageHttp,
    parent_uuid: &str,
    page: u64,
    page_size: u64,
    object_kind: Option<&str>,
    name: Option<&str>,
) -> Result<Listing<StorageObject>, KbError> {
    let query = ObjectsQuery {
        parent_uuid,
        page,
        page_size,
        object_kind,
        name: name.filter(|text| !text.is_empty()),
    };
    let data: Page<StorageObject> = http.typed(Call::get(OBJECTS_PATH).query(&query)).await?;
    Ok(data.objects())
}

/// 云盘按文件名搜（§5.7），只返回文件。
pub(crate) async fn search_names(
    http: &StorageHttp,
    name: &str,
    parent_uuid: Option<&str>,
    page: u64,
    page_size: u64,
) -> Result<Listing<StorageObject>, KbError> {
    let query = NameSearchQuery {
        name,
        page,
        page_size,
        parent_uuid,
    };
    let data: Page<StorageObject> = http.typed(Call::get(SEARCH_PATH).query(&query)).await?;
    Ok(data.counted())
}

pub(crate) async fn object_detail(
    http: &StorageHttp,
    uuid: &str,
) -> Result<StorageObject, KbError> {
    assert_uuid(uuid, FIELD_OBJECT_UUID)?;
    http.typed(Call::get(object_path(uuid))).await
}

/// `doc` 的 Markdown 原文（§5.15 `representation=original`）：不是信封，按 UTF-8 解码并去掉 BOM。
pub(crate) async fn document_markdown(http: &StorageHttp, uuid: &str) -> Result<String, KbError> {
    assert_uuid(uuid, FIELD_OBJECT_UUID)?;
    let query = ContentQuery {
        object_uuid: uuid,
        disposition: DISPOSITION_INLINE,
        representation: REPRESENTATION_ORIGINAL,
    };
    let raw = http.bytes(Call::get(CONTENT_PATH).query(&query)).await?;
    let text = String::from_utf8_lossy(&raw);
    Ok(text.strip_prefix(UTF8_BOM).unwrap_or(&text).to_string())
}

pub(crate) async fn knowledge_tree(
    http: &StorageHttp,
    folder_uuid: Option<&str>,
) -> Result<KnowledgeTree, KbError> {
    let body = TreeBody {
        op: OP_TREE,
        folder_uuid: folder_field(folder_uuid)?,
    };
    http.typed(documents(&body)).await
}

pub(crate) async fn list_documents(
    http: &StorageHttp,
    folder_uuid: &str,
    page: u64,
    page_size: u64,
) -> Result<Listing<DocumentItem>, KbError> {
    assert_non_empty(folder_uuid, FIELD_FOLDER_UUID)?;
    let body = ListBody {
        op: OP_LIST,
        folder_uuid,
        page,
        page_size,
    };
    let data: Page<DocumentItem> = http.typed(documents(&body)).await?;
    Ok(data.counted())
}

fn search_body<'a>(
    op: &'a str,
    q: &'a str,
    folder_uuid: Option<&'a str>,
    node_types: Option<&'a [&'a str]>,
    page: u64,
    page_size: u64,
) -> Result<SearchBody<'a>, KbError> {
    assert_query(q)?;
    Ok(SearchBody {
        op,
        q,
        folder_uuid: folder_field(folder_uuid)?,
        node_types,
        page,
        page_size,
    })
}

pub(crate) async fn search_documents(
    http: &StorageHttp,
    q: &str,
    folder_uuid: Option<&str>,
    page: u64,
    page_size: u64,
) -> Result<Listing<SearchHit>, KbError> {
    let body = search_body(OP_SEARCH, q, folder_uuid, None, page, page_size)?;
    let data: Page<SearchHit> = http.typed(documents(&body)).await?;
    Ok(data.counted())
}

/// 只查编辑器能定位的结构节点（[`BLOCK_NODE_TYPES`]）。
pub(crate) async fn search_blocks(
    http: &StorageHttp,
    q: &str,
    folder_uuid: Option<&str>,
    page: u64,
    page_size: u64,
) -> Result<Listing<BlockHit>, KbError> {
    let types: &[&str] = &BLOCK_NODE_TYPES;
    let body = search_body(
        OP_SEARCH_BLOCKS,
        q,
        folder_uuid,
        Some(types),
        page,
        page_size,
    )?;
    let data: Page<BlockHit> = http.typed(documents(&body)).await?;
    Ok(data.counted())
}
