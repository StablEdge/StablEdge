//! `turn.send.attachments`（GUI 壳协议 v1，桥 1.8.0）：壳给的本机图片路径，校验后转成和图形版同形的
//! `image_attachments`（`{path, name, mime_type}`，即 `python/app/api/agent/history_contracts.py` 的
//! `ImageAttachment`），不新开存储路径。
//!
//! 宿主只看文件元数据，不读也不写文件本身：图片由 sidecar 按路径读、按它自己的预算压缩，和图形版一样。
//! 图片白名单复用 `file_manager::manifest` 的 `MODEL_IMAGE_MEDIA_TYPES` / `MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES`
//! （三端一致，源头是前端 `modelImageMedia.ts` 的 `isModelImageInputMediaType`），这里不另抄一份。
//! 张数和大小上限见 `protocol_attachments.rs`。

use std::fs::Metadata;
use std::path::Path;

use serde_json::{json, Value};

use super::protocol::attachments::{MAX_IMAGE_ATTACHMENTS_PER_TURN, MAX_IMAGE_ATTACHMENT_BYTES};
use super::protocol::{codes, BridgeError};
use super::text::{keys, localized};
use crate::commands::file_manager::manifest::{
    guess_mime, is_image_ext, MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES, MODEL_IMAGE_MEDIA_TYPES,
};

/// `turn.send` 的参数名，以及每一项的字段名。
const PARAM: &str = "attachments";
const FIELD_PATH: &str = "path";
const FIELD_NAME: &str = "name";
const FIELD_MIME_TYPE: &str = "mime_type";
/// 错误对象里另带的上限字段（张数或字节数）。
const FIELD_LIMIT: &str = "limit";
/// 文案里的大小上限按 MiB 显示。
const BYTES_PER_MIB: u64 = 1024 * 1024;

/// 一轮的上限。线上只用 [`Limits::PROTOCOL`]；单测换小数，免得造 20 MiB 的文件。
#[derive(Debug, Clone, Copy)]
pub(super) struct Limits {
    pub count: usize,
    pub bytes: u64,
}

impl Limits {
    pub const PROTOCOL: Self = Self {
        count: MAX_IMAGE_ATTACHMENTS_PER_TURN,
        bytes: MAX_IMAGE_ATTACHMENT_BYTES,
    };
}

/// 取出并校验 `params.attachments`：没给、给了 `null` 或空数组都回空表。任何一张不过整轮不发，
/// 调用方要在建对话、写用户消息之前调它。
pub(super) fn image_attachments(params: &Value) -> Result<Vec<Value>, BridgeError> {
    parse(params, Limits::PROTOCOL)
}

pub(super) fn parse(params: &Value, limits: Limits) -> Result<Vec<Value>, BridgeError> {
    let list = match params.get(PARAM) {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(list)) => list,
        Some(_) => return Err(invalid()),
    };
    if list.len() > limits.count {
        let limit = limits.count.to_string();
        return Err(localized(
            codes::TOO_MANY_ATTACHMENTS,
            keys::ATTACHMENT_TOO_MANY,
            &[(FIELD_LIMIT, &limit)],
        )
        .with_field(FIELD_LIMIT, limits.count));
    }
    list.iter().map(|item| one(item, limits)).collect()
}

/// 依次查：绝对路径、存在且是普通文件、扩展名在图片白名单里、不超过单张上限。
fn one(item: &Value, limits: Limits) -> Result<Value, BridgeError> {
    let path = text_field(item, FIELD_PATH).ok_or_else(invalid)?;
    let file = Path::new(path);
    if !file.is_absolute() {
        return Err(bad_path(keys::ATTACHMENT_NOT_ABSOLUTE, path));
    }
    let meta = std::fs::metadata(file)
        .ok()
        .filter(Metadata::is_file)
        .ok_or_else(|| bad_path(keys::ATTACHMENT_NOT_FOUND, path))?;
    let file_name = file
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    if !is_image_ext(&file_name) {
        return Err(bad_path(keys::ATTACHMENT_NOT_IMAGE, path));
    }
    if meta.len() > limits.bytes {
        let limit_mib = (limits.bytes / BYTES_PER_MIB).to_string();
        return Err(localized(
            codes::ATTACHMENT_TOO_LARGE,
            keys::ATTACHMENT_TOO_LARGE,
            &[(FIELD_PATH, path), (FIELD_LIMIT, &limit_mib)],
        )
        .with_field(FIELD_PATH, path)
        .with_field(FIELD_LIMIT, limits.bytes));
    }
    let name = text_field(item, FIELD_NAME).unwrap_or(file_name.as_str());
    // 壳给的类型不在白名单里就不信，按扩展名推断（扩展名已过白名单）。
    let mime_type = text_field(item, FIELD_MIME_TYPE)
        .map(str::to_ascii_lowercase)
        .filter(|media| is_model_image_media(media))
        .unwrap_or_else(|| guess_mime(&file_name).to_owned());
    Ok(json!({ FIELD_PATH: path, FIELD_NAME: name, FIELD_MIME_TYPE: mime_type }))
}

fn is_model_image_media(media: &str) -> bool {
    MODEL_IMAGE_MEDIA_TYPES.contains(&media) || MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES.contains(&media)
}

/// 非空字符串字段；空串按没给处理。
fn text_field<'a>(item: &'a Value, key: &str) -> Option<&'a str> {
    item.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn invalid() -> BridgeError {
    localized(codes::BAD_REQUEST, keys::ATTACHMENTS_INVALID, &[])
}

fn bad_path(key: &str, path: &str) -> BridgeError {
    localized(codes::BAD_REQUEST, key, &[(FIELD_PATH, path)])
}

#[cfg(test)]
#[path = "turn_attachments_tests.rs"]
mod tests;
