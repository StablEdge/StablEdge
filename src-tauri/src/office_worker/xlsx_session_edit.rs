//! Excel Canvas 会话的 edit（批 2，附录 A.1）：宿主命令到 worker `xlsx.session.edit` 的转发。
//! 草稿覆盖层、依赖重算、补丁编码都在 worker（`office-worker/xlsx-session-edit.mjs`）；
//! 宿主只校验缓存块数并给超时。

use std::sync::Arc;

use tokio::time::Duration;

use crate::commands::error::SerializableError;

use super::types::codes;
use super::xlsx_session_edit_types::{XlsxEditRequest, XlsxEditResult};
use super::OfficeWorkerManager;

/// worker 方法名；与 `office-worker/worker.mjs` 的方法表一致。
pub const METHOD_EDIT: &str = "xlsx.session.edit";

/// A.1 表：30 秒。牵连公式超过同步上限时 worker 先回 partial，不会把这次请求拖长。
const EDIT_TIMEOUT: Duration = Duration::from_secs(30);

/// 一次 edit 最多带的缓存块数；前端 `office-xlsx/data/xlsxSessionEdit.ts` 同值。
pub const XLSX_EDIT_MAX_CACHED_BLOCKS: usize = 64;

pub async fn edit_session(
    worker: Arc<OfficeWorkerManager>,
    req: XlsxEditRequest,
) -> Result<XlsxEditResult, SerializableError> {
    check_request(&req)?;
    worker
        .request_with_timeout(METHOD_EDIT, &req, EDIT_TIMEOUT)
        .await
}

fn check_request(req: &XlsxEditRequest) -> Result<(), SerializableError> {
    if req.cached_blocks.len() > XLSX_EDIT_MAX_CACHED_BLOCKS {
        return Err(SerializableError::new(
            codes::OFFICE_INVALID_PAYLOAD,
            format!(
                "edit takes at most {XLSX_EDIT_MAX_CACHED_BLOCKS} cached blocks, got {}",
                req.cached_blocks.len()
            ),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::xlsx_session_types::XlsxBlockKey;
    use super::*;

    fn request(cached: usize) -> XlsxEditRequest {
        XlsxEditRequest {
            session_id: "xs-1".into(),
            base_rev: 0,
            ops: Vec::new(),
            cached_blocks: (0..cached)
                .map(|i| XlsxBlockKey {
                    sheet_id: "1".into(),
                    br: i as u32,
                    bc: 0,
                })
                .collect(),
        }
    }

    #[test]
    fn rejects_too_many_cached_blocks() {
        assert!(check_request(&request(XLSX_EDIT_MAX_CACHED_BLOCKS)).is_ok());
        let err = check_request(&request(XLSX_EDIT_MAX_CACHED_BLOCKS + 1)).unwrap_err();
        assert_eq!(err.code, codes::OFFICE_INVALID_PAYLOAD);
    }

    /// 请求按 camelCase 发给 worker（worker 读 sessionId / baseRev / cachedBlocks）。
    #[test]
    fn serializes_camel_case() {
        let json = serde_json::to_value(request(1)).expect("serialize");
        assert_eq!(json["sessionId"], "xs-1");
        assert_eq!(json["baseRev"], 0);
        assert_eq!(json["cachedBlocks"][0]["sheetId"], "1");
    }
}
