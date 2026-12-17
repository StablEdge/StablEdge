//! Storage 写端点与前置校验：薄封装，请求字段与顺序同前端 `storageApi.ts` /
//! `storageDocumentsApi.ts`；可选字段没有值时省略（请求体禁止 `null`）。写请求不做重试。

use super::api::{assert_uuid, object_detail};
use super::codes::{msg_content_length, msg_name_length};
use super::constants::{
    CREATE_PATH, DOCUMENTS_PATH, DOCUMENT_CONTENT_MAX_CHARS, DOCUMENT_NAME_MAX_CHARS,
    FIELD_OBJECT_UUID, FIELD_PARENT_UUID, KIND_DOC, KIND_FOLDER, OBJECT_PATH, OP_RENAME,
    OP_UPDATE_CONTENT,
};
use super::error::KbError;
use super::http::{Call, StorageHttp};
use super::read_types::{list_item, KbListItem};
use super::text::{js_trim, utf16_len};
use super::wire::StorageObject;
use serde::Serialize;

#[derive(Serialize)]
struct CreateBody<'a> {
    object_kind: &'a str,
    name: &'a str,
    parent_uuid: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_md: Option<&'a str>,
}

#[derive(Serialize)]
struct PatchBody<'a> {
    op: &'a str,
    object_uuid: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_md: Option<&'a str>,
}

#[derive(Serialize)]
struct ObjectQuery<'a> {
    object_uuid: &'a str,
}

// ── 前置校验（同 `storageDocumentsValidation.ts`） ──

/// trim 后 1～255 个 UTF-16 码元（前端按 `length` 计）。
pub(crate) fn assert_document_name(name: &str) -> Result<(), KbError> {
    let units = utf16_len(js_trim(name));
    if units == 0 || units > DOCUMENT_NAME_MAX_CHARS {
        return Err(KbError::bad_request(msg_name_length(
            DOCUMENT_NAME_MAX_CHARS,
        )));
    }
    Ok(())
}

/// 最多 1000000 字符。后端按码点计，前端先按码元计、超了才按码点复核，这里同样两步。
pub(crate) fn assert_document_content(content: &str) -> Result<(), KbError> {
    if utf16_len(content) <= DOCUMENT_CONTENT_MAX_CHARS
        || content.chars().count() <= DOCUMENT_CONTENT_MAX_CHARS
    {
        return Ok(());
    }
    Err(KbError::bad_request(msg_content_length(
        DOCUMENT_CONTENT_MAX_CHARS,
    )))
}

// ── 端点 ──

fn create(kind: &str, parent_uuid: &str, name: &str, content_md: Option<&str>) -> Call {
    let body = CreateBody {
        object_kind: kind,
        name,
        parent_uuid,
        content_md,
    };
    Call::post(CREATE_PATH, &body)
}

/// 建目录（前端 `createStorageFolder`，没有前置校验）。
pub(crate) async fn create_folder(
    http: &StorageHttp,
    parent_uuid: &str,
    name: &str,
) -> Result<StorageObject, KbError> {
    http.typed(create(KIND_FOLDER, parent_uuid, name, None))
        .await
}

/// 新建原生文档；`content_md` 为 `None` 时不发这个字段。
pub(crate) async fn create_document(
    http: &StorageHttp,
    parent_uuid: &str,
    name: &str,
    content_md: Option<&str>,
) -> Result<StorageObject, KbError> {
    assert_uuid(parent_uuid, FIELD_PARENT_UUID)?;
    assert_document_name(name)?;
    if let Some(content) = content_md {
        assert_document_content(content)?;
    }
    http.typed(create(KIND_DOC, parent_uuid, name, content_md))
        .await
}

/// `PATCH op=rename`（只有原生文档能改名，由调用方先判）。
pub(crate) async fn rename_document(
    http: &StorageHttp,
    object_uuid: &str,
    name: &str,
) -> Result<StorageObject, KbError> {
    assert_uuid(object_uuid, FIELD_OBJECT_UUID)?;
    assert_document_name(name)?;
    let body = PatchBody {
        op: OP_RENAME,
        object_uuid,
        name: Some(name),
        content_md: None,
    };
    http.typed(Call::patch(DOCUMENTS_PATH, &body)).await
}

/// `PATCH op=update_content`；不带 `expected_content_updated_at`（版本比对由调用方先做，同前端）。
pub(crate) async fn update_content(
    http: &StorageHttp,
    object_uuid: &str,
    content_md: &str,
) -> Result<StorageObject, KbError> {
    assert_uuid(object_uuid, FIELD_OBJECT_UUID)?;
    assert_document_content(content_md)?;
    let body = PatchBody {
        op: OP_UPDATE_CONTENT,
        object_uuid,
        name: None,
        content_md: Some(content_md),
    };
    http.typed(Call::patch(DOCUMENTS_PATH, &body)).await
}

/// 删文件或文档：`DELETE /object?object_uuid=…`（前端 `deleteStorageFile`）。
pub(crate) async fn delete_object(http: &StorageHttp, object_uuid: &str) -> Result<(), KbError> {
    let query = ObjectQuery { object_uuid };
    http.data(Call::delete(OBJECT_PATH).query(&query))
        .await
        .map(drop)
}

/// 写接口的返回不带 capabilities：再取一次元数据给手机准确的 `can_write` / `can_delete`，
/// 取不到就用写接口返回的对象（前端 `objectOf`）。
pub(crate) async fn object_of(http: &StorageHttp, written: StorageObject) -> KbListItem {
    match object_detail(http, &written.uuid).await {
        Ok(detail) => list_item(detail),
        Err(_) => list_item(written),
    }
}
