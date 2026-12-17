//! 七个写帧（`docs/手机随行配对方案.md` §6.18），逐帧照抄前端 `bridgeKbWrite.ts`：
//! 参数不对回不带 message 的 `bad_request`，再按云端口径拦下不支持的操作，最后调写接口。
//! 登录判断、未知帧、失败映射与写后作废索引在 [`super::KbClient::kb_write`]。
//!
//! 云端口径（Storage API §5.12 / §5.14）：只有原生文档能改名；目录不能删。

use super::api::object_detail;
use super::api_write::{
    create_document, create_folder, delete_object, object_of, rename_document, update_content,
};
use super::codes::{
    KB_DELETE, KB_DOC_CREATE, KB_DOC_SAVE, KB_FOLDER_CREATE, KB_RENAME, KB_TEXTKB_CREATE,
    KB_UPLOAD, MSG_DELETE_FOLDER, MSG_DOC_CHANGED, MSG_NOT_TEXT_DOCUMENT, MSG_RENAME_UNSUPPORTED,
    MSG_UNSUPPORTED,
};
use super::constants::KIND_DOC;
use super::error::{KbError, KbErrorKind};
use super::frame::parse;
use super::http::StorageHttp;
use super::inbox::{received_path, upload_received};
use super::mobile_read::reply;
use super::read_types::KbListItem;
use super::text::js_trim;
use super::textkb::ensure_container;
use super::write_types::{
    DeleteFrame, DocCreateFrame, DocSaveFrame, FolderCreateFrame, KbEmptyBody, KbRef, KbSavedBody,
    KbTextKbCreatedBody, KbWrittenBody, RenameFrame, TextKbCreateFrame, UploadFrame,
};
use serde_json::Value;

pub(crate) async fn write_frame(
    http: &StorageHttp,
    kind: &str,
    body: &Value,
) -> Result<Value, KbError> {
    match kind {
        KB_UPLOAD => upload(parse(body)).await,
        KB_FOLDER_CREATE => folder_create(http, parse(body)).await,
        KB_RENAME => rename(http, parse(body)).await,
        KB_DELETE => delete(http, parse(body)).await,
        KB_DOC_SAVE => doc_save(http, parse(body)).await,
        KB_DOC_CREATE => doc_create(http, parse(body)).await,
        KB_TEXTKB_CREATE => text_kb_create(http, parse(body)).await,
        _ => Err(KbError::bad_request(MSG_UNSUPPORTED)),
    }
}

/// 两个字段都非空（`name` 先 trim）才往下走，否则回不带 message 的 `bad_request`。
fn required<'a>(id: &'a str, name: &'a str) -> Result<(&'a str, &'a str), KbError> {
    let name = js_trim(name);
    if id.is_empty() || name.is_empty() {
        return Err(KbError::invalid_frame());
    }
    Ok((id, name))
}

fn written(object: KbListItem) -> Result<Value, KbError> {
    reply(KbWrittenBody { object })
}

async fn upload(frame: UploadFrame) -> Result<Value, KbError> {
    let source = received_path(frame.file.as_ref());
    let (Some(source), false) = (source, frame.parent_uuid.is_empty()) else {
        return Err(KbError::invalid_frame());
    };
    written(upload_received(&frame.parent_uuid, &source).await?)
}

async fn folder_create(http: &StorageHttp, frame: FolderCreateFrame) -> Result<Value, KbError> {
    let (parent, name) = required(&frame.parent_uuid, &frame.name)?;
    let folder = create_folder(http, parent, name).await?;
    written(object_of(http, folder).await)
}

async fn rename(http: &StorageHttp, frame: RenameFrame) -> Result<Value, KbError> {
    let (uuid, name) = required(&frame.object_uuid, &frame.name)?;
    let detail = object_detail(http, uuid).await?;
    if detail.object_kind != KIND_DOC {
        return Err(KbError::bad_request(MSG_RENAME_UNSUPPORTED));
    }
    let renamed = rename_document(http, uuid, name).await?;
    written(object_of(http, renamed).await)
}

async fn delete(http: &StorageHttp, frame: DeleteFrame) -> Result<Value, KbError> {
    let uuid = frame.object_uuid.as_str();
    if uuid.is_empty() {
        return Err(KbError::invalid_frame());
    }
    let detail = object_detail(http, uuid).await?;
    if detail.is_dir {
        return Err(KbError::bad_request(MSG_DELETE_FOLDER));
    }
    delete_object(http, uuid).await?;
    reply(KbEmptyBody {})
}

/// 手机带了 `base_updated_at` 时先比版本，对不上回 `conflict`，不覆盖别处的修改。
async fn doc_save(http: &StorageHttp, frame: DocSaveFrame) -> Result<Value, KbError> {
    let uuid = frame.object_uuid.as_str();
    let (Some(Value::String(markdown)), false) = (&frame.markdown, uuid.is_empty()) else {
        return Err(KbError::invalid_frame());
    };
    let base = match &frame.base_updated_at {
        None | Some(Value::Null) => None,
        Some(Value::String(base)) => Some(base.as_str()),
        Some(_) => return Err(KbError::invalid_frame()),
    };
    let detail = object_detail(http, uuid).await?;
    if detail.object_kind != KIND_DOC {
        return Err(KbError::bad_request(MSG_NOT_TEXT_DOCUMENT));
    }
    if base.is_some_and(|base| detail.updated_at.as_deref().unwrap_or_default() != base) {
        return Err(KbError::new(
            KbErrorKind::Conflict,
            Some(MSG_DOC_CHANGED.to_string()),
        ));
    }
    let saved = update_content(http, uuid, markdown).await?;
    reply(KbSavedBody {
        updated_at: saved.updated_at,
    })
}

async fn doc_create(http: &StorageHttp, frame: DocCreateFrame) -> Result<Value, KbError> {
    let (parent, name) = required(&frame.parent_uuid, &frame.name)?;
    let markdown = match &frame.markdown {
        None => None,
        Some(Value::String(markdown)) => Some(markdown.as_str()),
        Some(_) => return Err(KbError::invalid_frame()),
    };
    let created = create_document(http, parent, name, markdown).await?;
    written(object_of(http, created).await)
}

async fn text_kb_create(http: &StorageHttp, frame: TextKbCreateFrame) -> Result<Value, KbError> {
    let (entry, name) = required(&frame.entry_uuid, &frame.name)?;
    let container = ensure_container(http, entry).await?;
    let kb = create_folder(http, &container, name).await?;
    reply(KbTextKbCreatedBody {
        kb: KbRef {
            uuid: kb.uuid,
            name: kb.name,
        },
    })
}
