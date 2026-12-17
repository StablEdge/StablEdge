//! Excel Canvas 会话（附录 A.1）：宿主命令到 worker `xlsx.session.*` 的转发。
//!
//! 宿主只做三件事：按文件访问范围校验路径、把临时目录交给 worker、按方法给超时。
//! 会话表、块解析、显示值编码都在 worker（`office-worker/xlsx-session*.mjs`）。
//! edit 归批 2，在 `xlsx_session_edit.rs` + `xlsx_session_edit_types.rs`。
//! 开、查、关两种宿主都编（终端桥一次性查询用）；排版和取块只有图形版画布用，只在 `gui` 下编。

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;
use tokio::time::Duration;

use crate::commands::error::SerializableError;
use crate::security::error::SecurityError;
use crate::security::fs_guard::PathDecision;
use crate::security::FileSecurityGuard;

use super::types::codes;
use super::xlsx_session_types::{
    XlsxCloseRequest, XlsxQuery, XlsxQueryRequest, XlsxQueryResult, XlsxSessionOpenRequest,
    XlsxSessionOpenResult,
};
#[cfg(feature = "gui")]
use super::xlsx_session_types::{
    XlsxLayoutRequest, XlsxReadBlocksRequest, XlsxReadBlocksResult, XlsxSheetLayout,
};
use super::xlsx_tmp::ensure_xlsx_tmp_dir;
use super::OfficeWorkerManager;

/// worker 方法名；与 `office-worker/worker.mjs` 的常量一致。
pub mod method {
    pub const OPEN: &str = "xlsx.session.open";
    #[cfg(feature = "gui")]
    pub const LAYOUT: &str = "xlsx.session.layout";
    #[cfg(feature = "gui")]
    pub const READ_BLOCKS: &str = "xlsx.session.readBlocks";
    pub const QUERY: &str = "xlsx.session.query";
    pub const CLOSE: &str = "xlsx.session.close";
}

/// 按方法的超时（A.1 表）：打开和排版要扫整张表，取块和关会话是轻量请求。
const OPEN_TIMEOUT: Duration = Duration::from_secs(120);
#[cfg(feature = "gui")]
const LAYOUT_TIMEOUT: Duration = Duration::from_secs(120);
#[cfg(feature = "gui")]
const READ_BLOCKS_TIMEOUT: Duration = Duration::from_secs(15);
const QUERY_TIMEOUT: Duration = Duration::from_secs(30);
/// rangeText 要把整个选区拼成 TSV / HTML，单独放宽。
const QUERY_RANGE_TEXT_TIMEOUT: Duration = Duration::from_secs(120);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(10);

/// 一次 readBlocks 最多取的块数；与 worker `xlsx-session-constants.mjs::MAX_BLOCKS_PER_READ` 一致。
#[cfg(feature = "gui")]
pub const XLSX_SESSION_MAX_BLOCKS_PER_READ: usize = 8;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkerOpenParams<'a> {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<&'a str>,
    tmp_dir: String,
}

/// worker 的 close 回 `{ closed }`（应答协议不允许空 result），宿主对前端返回 null。
#[derive(Deserialize)]
struct WorkerCloseResult {
    #[allow(dead_code)]
    closed: bool,
}

pub async fn open_session(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    worker: Arc<OfficeWorkerManager>,
    req: XlsxSessionOpenRequest,
) -> Result<XlsxSessionOpenResult, SerializableError> {
    let resolved = {
        let guard = fs_guard.read().await;
        guard
            .validate_path(&req.path)
            .map_err(|e| open_path_error(&guard, &req.path, e))?
    };
    let tmp_dir = ensure_xlsx_tmp_dir(user_root).await?;
    let params = WorkerOpenParams {
        path: resolved.to_string_lossy().into_owned(),
        session_id: req.session_id.as_deref(),
        tmp_dir: tmp_dir.to_string_lossy().into_owned(),
    };
    worker
        .request_with_timeout(method::OPEN, &params, OPEN_TIMEOUT)
        .await
}

/// 打开会话时的路径拒绝：只有「受限模式下不在允许范围内」透出 `OFFICE_PATH_DENIED`（前端据此改用旧编辑器）；
/// 私有目录、产品目录、`..`、系统禁区等其余拒绝和读失败仍是 `OFFICE_IO_FAILED`，不给兜底。
fn open_path_error(guard: &FileSecurityGuard, path: &str, err: SecurityError) -> SerializableError {
    let denied =
        matches!(err, SecurityError::PathTraversal(_)) && outside_allowed_scope(guard, path);
    let code = if denied {
        codes::OFFICE_PATH_DENIED
    } else {
        codes::OFFICE_IO_FAILED
    };
    SerializableError::new(code, err.to_string())
}

/// 原样路径和解析后的路径都只被判「不在受限白名单里」（`PathDecision::Ask`）才算越界；
/// 任一侧被判 Deny（私有目录段、产品目录、子代理报告）都不算。判定复用网关的三层决策。
fn outside_allowed_scope(guard: &FileSecurityGuard, path: &str) -> bool {
    let raw = Path::new(path);
    if path.contains("..") || !raw.is_absolute() {
        return false;
    }
    let resolved = raw.canonicalize().unwrap_or_else(|_| raw.to_path_buf());
    [raw, resolved.as_path()].iter().all(|candidate| {
        guard.classify_resolved_path_for_thread(candidate, None) == PathDecision::Ask
    })
}

#[cfg(feature = "gui")]
pub async fn sheet_layout(
    worker: Arc<OfficeWorkerManager>,
    req: XlsxLayoutRequest,
) -> Result<XlsxSheetLayout, SerializableError> {
    worker
        .request_with_timeout(method::LAYOUT, &req, LAYOUT_TIMEOUT)
        .await
}

#[cfg(feature = "gui")]
pub async fn read_blocks(
    worker: Arc<OfficeWorkerManager>,
    req: XlsxReadBlocksRequest,
) -> Result<XlsxReadBlocksResult, SerializableError> {
    if req.blocks.len() > XLSX_SESSION_MAX_BLOCKS_PER_READ {
        return Err(SerializableError::new(
            codes::OFFICE_INVALID_PAYLOAD,
            format!(
                "readBlocks takes at most {XLSX_SESSION_MAX_BLOCKS_PER_READ} blocks, got {}",
                req.blocks.len()
            ),
        ));
    }
    worker
        .request_with_timeout(method::READ_BLOCKS, &req, READ_BLOCKS_TIMEOUT)
        .await
}

pub async fn query(
    worker: Arc<OfficeWorkerManager>,
    req: XlsxQueryRequest,
) -> Result<XlsxQueryResult, SerializableError> {
    let limit = match req.query {
        XlsxQuery::RangeText(_) => QUERY_RANGE_TEXT_TIMEOUT,
        _ => QUERY_TIMEOUT,
    };
    worker
        .request_with_timeout(method::QUERY, &req, limit)
        .await
}

pub async fn close_session(
    worker: Arc<OfficeWorkerManager>,
    req: XlsxCloseRequest,
) -> Result<(), SerializableError> {
    let _: WorkerCloseResult = worker
        .request_with_timeout(method::CLOSE, &req, CLOSE_TIMEOUT)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::super::xlsx_tmp::xlsx_tmp_dir;
    use super::*;

    /// 临时目录在 xlsx_tmp.rs（批 2），这里只核对它和存储域登记的路径一致。
    #[test]
    fn tmp_dir_matches_storage_domain() {
        let domain = crate::storage::domains::STORAGE_DOMAINS
            .iter()
            .find(|domain| domain.id == "user.office_xlsx_tmp")
            .expect("user.office_xlsx_tmp registered");
        let root = Path::new("root");
        let expected = domain.location.replace("<user_root>", "root");
        assert_eq!(xlsx_tmp_dir(root), PathBuf::from(expected));
    }

    /// 受限档：只放行 `user_root`（含对话目录、知识库）与工作区。
    fn restricted_guard(user_root: &Path) -> FileSecurityGuard {
        let mut config = crate::security::UserConfig::default_config(user_root);
        config.access_scope = crate::security::user_config::AccessScope::Restricted;
        config.knowledge_base_path = user_root.join("kb");
        config.workspace_paths = Vec::new();
        let conversations = user_root.join("conversations");
        let mut guard = FileSecurityGuard::new(&config, user_root, &conversations);
        guard.set_workspace_runtime(user_root.join("projects"), None, true);
        guard
    }

    fn open_error_code(guard: &FileSecurityGuard, file: &Path) -> String {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, b"xlsx").unwrap();
        let path = file.to_string_lossy().into_owned();
        let err = guard.validate_path(&path).expect_err("guard must reject");
        open_path_error(guard, &path, err).code
    }

    #[test]
    fn path_outside_restricted_scope_is_path_denied() {
        let root = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let guard = restricted_guard(root.path());
        let file = elsewhere.path().join("book.xlsx");
        assert_eq!(open_error_code(&guard, &file), codes::OFFICE_PATH_DENIED);
    }

    /// 私有目录里的文件不能兜底到旧编辑器（旧编辑器读 data URL 不过网关），在不在白名单里都一样。
    #[test]
    fn private_data_path_stays_io_failed() {
        let root = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let guard = restricted_guard(root.path());
        for base in [root.path(), elsewhere.path()] {
            let file = base
                .join(crate::security::fs_guard::PRIVATE_DATA_DIR)
                .join("book.xlsx");
            assert_eq!(open_error_code(&guard, &file), codes::OFFICE_IO_FAILED);
        }
    }

    #[test]
    fn dot_dot_path_stays_io_failed() {
        let root = tempfile::tempdir().unwrap();
        let guard = restricted_guard(root.path());
        let path = format!("{}/../book.xlsx", root.path().display());
        let err = guard
            .validate_path(&path)
            .expect_err("guard must reject ..");
        assert_eq!(
            open_path_error(&guard, &path, err).code,
            codes::OFFICE_IO_FAILED
        );
    }
}
