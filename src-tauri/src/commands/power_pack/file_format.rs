//! 功力包导出文件（`stabledge.power-pack` v1）的结构与互转。
//!
//! 文件只描述点名清单：包名、图标、说明、版本、成员（种类 + 身份 + 展示名 + 可选来源提示）。
//! 不带任何能力本身、凭据或本机路径；导入时整份重新清洗校验，不信任文件里的任何字段。
//! 0.4.5 不做私有包：导出不写私有标记，导入时文件里带了也忽略（不认识的键 serde 直接跳过）。

use serde::{Deserialize, Serialize};

use super::codes::{
    FILE_FORMAT, FILE_FORMAT_VERSION, IMPORT_MAX_BYTES, POWER_PACK_IMPORT_INVALID,
    POWER_PACK_STORE_FAILED,
};
use super::rules::{normalize_header, normalize_members};
use crate::commands::error::{CommandResult, SerializableError};
use crate::storage::db::power_pack::{PowerPack, PowerPackMember, PACK_SOURCE_IMPORTED};

const DEFAULT_VERSION: i64 = 1;

fn default_version() -> i64 {
    DEFAULT_VERSION
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackFile {
    format: String,
    format_version: u32,
    pack: PackFileBody,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackFileBody {
    #[serde(default)]
    id: String,
    name: String,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    description: String,
    #[serde(default = "default_version")]
    version: i64,
    #[serde(default)]
    members: Vec<PackFileMember>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackFileMember {
    kind: String,
    target: String,
    #[serde(default)]
    title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    install_hint: Option<serde_json::Value>,
}

fn import_invalid(detail: impl Into<String>) -> SerializableError {
    SerializableError::new(POWER_PACK_IMPORT_INVALID, detail)
}

/// 包 → 导出文本（缩进 JSON）。成员的来源提示原样带出（存的是 JSON 文本，读不懂的丢掉）。
pub(super) fn build_file(pack: &PowerPack) -> CommandResult<String> {
    let members = pack
        .members
        .iter()
        .map(|member| PackFileMember {
            kind: member.kind.clone(),
            target: member.target.clone(),
            title: member.title.clone(),
            install_hint: member
                .install_hint
                .as_deref()
                .and_then(|hint| serde_json::from_str(hint).ok()),
        })
        .collect();
    let file = PackFile {
        format: FILE_FORMAT.to_string(),
        format_version: FILE_FORMAT_VERSION,
        pack: PackFileBody {
            id: pack.pack_id.clone(),
            name: pack.name.clone(),
            icon: pack.icon.clone(),
            description: pack.description.clone(),
            version: pack.version,
            members,
        },
    };
    serde_json::to_string_pretty(&file)
        .map_err(|error| SerializableError::internal(POWER_PACK_STORE_FAILED, error))
}

/// 导入文本 → 待落库的包（`pack_id` 为空、时间为 0，由调用方补）。格式不对、超限、内容不合法都报
/// `POWER_PACK_IMPORT_INVALID`，原因写在 message 里。
pub(super) fn parse_file(text: &str) -> CommandResult<PowerPack> {
    if text.len() > IMPORT_MAX_BYTES {
        return Err(import_invalid(format!(
            "file exceeds {IMPORT_MAX_BYTES} bytes"
        )));
    }
    let file: PackFile = serde_json::from_str(text.trim())
        .map_err(|error| import_invalid(format!("not a power pack file: {error}")))?;
    if file.format != FILE_FORMAT || file.format_version != FILE_FORMAT_VERSION {
        return Err(import_invalid(format!(
            "unsupported format {} v{}",
            file.format, file.format_version
        )));
    }
    let body = file.pack;
    let header = normalize_header(&body.name, body.icon.as_deref(), &body.description)
        .map_err(|error| import_invalid(error.message))?;
    let members = body
        .members
        .into_iter()
        .map(|member| PowerPackMember {
            kind: member.kind,
            target: member.target,
            title: member.title,
            install_hint: member.install_hint.map(|hint| hint.to_string()),
        })
        .collect();
    let members = normalize_members(members).map_err(|error| import_invalid(error.message))?;
    let source_ref = Some(body.id.trim().to_string()).filter(|id| !id.is_empty());
    Ok(PowerPack {
        pack_id: String::new(),
        name: header.name,
        icon: header.icon,
        description: header.description,
        version: body.version.max(DEFAULT_VERSION),
        source: PACK_SOURCE_IMPORTED.to_string(),
        source_ref,
        is_private: false,
        pinned: false,
        created_at: 0,
        updated_at: 0,
        members,
    })
}

#[cfg(test)]
#[path = "file_format_tests.rs"]
mod tests;
