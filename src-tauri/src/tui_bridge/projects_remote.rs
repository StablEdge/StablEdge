//! SSH 主机与远程项目（C9-remote）：主机增删改查、测试连接、信任指纹、浏览远端目录、登记远程项目。
//!
//! 主体同图形版 `commands::remote_core` 与 `workspace_core::remote_register`。凭据（密码或私钥口令）只经
//! `remote.hosts.upsert` 进系统凭据管理器，不落库、不写日志、永不回传；测草稿时只在内存里用一次。
//! 信任指纹在宿主侧再测一次：只接受「首次连接且指纹与用户看过的一致」，指纹变了一律不替换。

use serde_json::{json, Value};

use super::names::{codes, kinds};
use super::{changed, confirm_card, confirmed, service_error, text_keys};
use crate::commands::remote_core::{self, status, SshTestConnectionResult};
use crate::commands::workspace_core::remote_register;
use crate::remote::codes::SSH_HOST_KEY_MISMATCH;
use crate::remote::profile::SshProfileSaveRequest;
use crate::tui_bridge::manage::{bad_param, check_scope, to_json, write_guard};
use crate::tui_bridge::protocol::{optional_str, required_str, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;

const PARAM_ID: &str = "id";
const PARAM_DRAFT: &str = "draft";
const PARAM_FINGERPRINT: &str = "fingerprint";
const PARAM_PROFILE_ID: &str = "profile_id";
const PARAM_REMOTE_PATH: &str = "remote_path";
const PARAM_PATH: &str = "path";
const PARAM_NAME: &str = "name";
const FIELD_FINGERPRINT: &str = "fingerprint";
const FIELD_KEY_TYPE: &str = "key_type";
/// 删除确认卡附带的主机概要字段名。
const FIELD_HOST: &str = "host";
/// 信任成功时回的 `status`（测试连接的三种之外多这一种）。
pub(super) const STATUS_TRUSTED: &str = "trusted";
/// 不给 `path` 时从远端根目录开始（同图形版 `RemoteDirBrowser` 的 `REMOTE_ROOT`）。
const REMOTE_ROOT: &str = "/";
const OP_UPSERT: &str = "tui_ssh_profile_save";
const OP_DELETE: &str = "tui_ssh_profile_delete";
const OP_TRUST: &str = "tui_ssh_trust_host";
const OP_REGISTER: &str = "tui_workspace_register_remote";

/// 测试 / 信任的对象：已保存的主机，或还没保存的表单。
enum Target {
    Saved(String),
    Draft(Box<SshProfileSaveRequest>),
}

fn draft_of(value: &Value) -> Result<SshProfileSaveRequest, BridgeError> {
    serde_json::from_value(value.clone()).map_err(|_| bad_param(PARAM_DRAFT))
}

fn target(params: &Value) -> Result<Target, BridgeError> {
    if let Some(draft) = params.get(PARAM_DRAFT).filter(|v| v.is_object()) {
        return Ok(Target::Draft(Box::new(draft_of(draft)?)));
    }
    Ok(Target::Saved(required_str(params, PARAM_ID)?.to_owned()))
}

pub(super) async fn list() -> BridgeResult {
    let hosts = remote_core::list(crate::host::app_state()).map_err(service_error)?;
    Ok(json!({ "hosts": to_json(&hosts) }))
}

pub(super) async fn upsert(params: &Value) -> BridgeResult {
    let request = draft_of(params)?;
    let state = crate::host::app_state();
    let info = {
        let _guard = write_guard(state, OP_UPSERT).await?;
        remote_core::save(state, request)
            .await
            .map_err(service_error)?
    };
    changed(kinds::REMOTE_HOSTS, Some(&info.id));
    Ok(to_json(&info))
}

pub(super) async fn delete(params: &Value) -> BridgeResult {
    let id = required_str(params, PARAM_ID)?;
    let state = crate::host::app_state();
    let record = remote_core::profile(state, id).map_err(service_error)?;
    if !confirmed(params) {
        let summary = json!({
            "id": record.id,
            "name": record.name,
            "host": record.host,
            "port": record.port,
            "username": record.username,
        });
        return Err(confirm_card(
            text_keys::HOST_DELETE_CONFIRM,
            &[("name", &record.name)],
            FIELD_HOST,
            summary,
            None,
        ));
    }
    {
        let _guard = write_guard(state, OP_DELETE).await?;
        remote_core::delete(state, id)
            .await
            .map_err(service_error)?;
    }
    changed(kinds::REMOTE_HOSTS, Some(id));
    Ok(json!({ "deleted": true, "id": id }))
}

pub(super) async fn test(params: &Value) -> BridgeResult {
    let state = crate::host::app_state();
    let result = match target(params)? {
        Target::Saved(id) => remote_core::test(state, &id).await,
        Target::Draft(draft) => remote_core::test_draft(state, *draft).await,
    }
    .map_err(service_error)?;
    Ok(to_json(&result))
}

/// 测试结果怎么落到信任上（纯判断，便于单测）。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum TrustStep {
    /// 已信任，什么都不用写。
    AlreadyTrusted,
    /// 首次连接、指纹一致：写入这个指纹与钥匙类型。
    Write {
        fingerprint: String,
        key_type: String,
    },
    /// 首次连接但指纹与用户看过的不同。
    Stale,
    /// 指纹变了：不替换。
    Mismatch,
}

pub(super) fn trust_step(result: &SshTestConnectionResult, seen: &str) -> TrustStep {
    match result.status.as_str() {
        status::OK => TrustStep::AlreadyTrusted,
        status::UNKNOWN_HOST if result.fingerprint.as_deref() == Some(seen) => TrustStep::Write {
            fingerprint: seen.to_owned(),
            key_type: result.key_type.clone().unwrap_or_default(),
        },
        status::UNKNOWN_HOST => TrustStep::Stale,
        _ => TrustStep::Mismatch,
    }
}

fn with_key(error: BridgeError, result: &SshTestConnectionResult) -> BridgeError {
    error
        .with_field(FIELD_FINGERPRINT, result.fingerprint.clone())
        .with_field(FIELD_KEY_TYPE, result.key_type.clone())
}

pub(super) async fn trust(params: &Value) -> BridgeResult {
    let seen = required_str(params, PARAM_FINGERPRINT)?;
    let state = crate::host::app_state();
    // 要走网络：只核作用域，不持写锁（同 `manage::check_scope` 的约定）。
    check_scope(state, OP_TRUST)?;
    let (record, result) = match target(params)? {
        Target::Saved(id) => {
            let record = remote_core::profile(state, &id).map_err(service_error)?;
            (record, remote_core::test(state, &id).await)
        }
        Target::Draft(draft) => {
            let record = remote_core::draft_record((*draft).clone()).map_err(service_error)?;
            (record, remote_core::test_draft(state, *draft).await)
        }
    };
    let result = result.map_err(service_error)?;
    match trust_step(&result, seen) {
        TrustStep::AlreadyTrusted => Ok(json!({ "status": status::OK })),
        TrustStep::Write {
            fingerprint,
            key_type,
        } => {
            remote_core::trust(state, &record.host, record.port, &fingerprint, &key_type)
                .map_err(service_error)?;
            changed(kinds::REMOTE_HOSTS, Some(&record.id));
            Ok(
                json!({ "status": STATUS_TRUSTED, "fingerprint": fingerprint, "key_type": key_type }),
            )
        }
        TrustStep::Stale => Err(with_key(
            localized(
                codes::REMOTE_FINGERPRINT_STALE,
                text_keys::FINGERPRINT_STALE,
                &[],
            ),
            &result,
        )),
        TrustStep::Mismatch => Err(with_key(
            BridgeError::new(
                SSH_HOST_KEY_MISMATCH,
                result.message.clone().unwrap_or_default(),
            ),
            &result,
        )),
    }
}

pub(super) async fn list_dir(params: &Value) -> BridgeResult {
    let profile_id = required_str(params, PARAM_PROFILE_ID)?;
    let path = optional_str(params, PARAM_PATH).unwrap_or(REMOTE_ROOT);
    let entries = remote_core::list_dir(crate::host::app_state(), profile_id, path)
        .await
        .map_err(service_error)?;
    Ok(json!({ "path": path, "entries": to_json(&entries) }))
}

pub(super) async fn register(params: &Value) -> BridgeResult {
    let profile_id = required_str(params, PARAM_PROFILE_ID)?;
    let remote_path = required_str(params, PARAM_REMOTE_PATH)?;
    let name = optional_str(params, PARAM_NAME).map(str::to_owned);
    let state = crate::host::app_state();
    // SFTP 建连与读写标记要走网络：只核作用域，不持写锁。
    check_scope(state, OP_REGISTER)?;
    let info = remote_register::register(state, profile_id, remote_path, name, |_| {})
        .await
        .map_err(service_error)?;
    changed(kinds::WORKSPACES, Some(&info.uuid));
    Ok(to_json(&info))
}
