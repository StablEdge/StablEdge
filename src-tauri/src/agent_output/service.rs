use super::constants::{
    ALLOWED_SOURCES, FILE_OWNED_SOURCES, LEGACY_IMPORT_STATE_DONE, LEGACY_IMPORT_STATE_KEY,
    MAX_DESCRIPTION_CHARS, MAX_IDEMPOTENCY_KEY_CHARS, MAX_ID_CHARS, MAX_SOURCE_CHARS,
    MAX_TITLE_CHARS, SOURCE_IMPORT, UNKNOWN_MIME_TYPE,
};
use super::error::AgentOutputError;
use super::manifest;
use super::repository::{self, NewAgentOutput};
use super::types::{AgentOutputDeleteResult, AgentOutputRecordRequest, AgentOutputRow};
use crate::security::path_norm::external_string;
use crate::security::FileSecurityGuard;
use crate::storage::db::user_schema::{open_user_db, runtime_get, runtime_set};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

pub struct AgentOutputService {
    pub(super) user_root: PathBuf,
    conversations_dir: PathBuf,
}

impl AgentOutputService {
    pub fn new(user_root: PathBuf, conversations_dir: PathBuf) -> Self {
        Self {
            user_root,
            conversations_dir,
        }
    }

    pub fn record(
        &self,
        request: AgentOutputRecordRequest,
        guard: &FileSecurityGuard,
    ) -> Result<AgentOutputRow, AgentOutputError> {
        self.record_at(request, guard, chrono::Utc::now().timestamp())
    }

    pub fn list_thread(
        &self,
        thread_id: &str,
        guard: &FileSecurityGuard,
    ) -> Result<Vec<AgentOutputRow>, AgentOutputError> {
        validate_required("thread_id", thread_id, MAX_ID_CHARS)?;
        // 每次打开对话都会走到这里。全局导入完成后旧 manifest 已全部入库，不必再逐条
        // stat + 幂等写一遍；只有全局导入尚未完成时才为当前 thread 先行补齐。
        if !self.legacy_import_done()? {
            self.import_thread_manifest(thread_id, guard)?;
        }
        let conn = open_user_db(&self.user_root)?;
        repository::list_thread(&conn, thread_id).map_err(Into::into)
    }

    /// 这一轮的交付物。与 [`Self::list_thread`] 不同，**不**触发旧版 manifest 导入：这条
    /// 路径跑在每轮渠道对话结束后，导入可能扫上千个文件，而按 `stream_id` 过滤时那些老
    /// 数据一条都不会命中。
    pub fn list_by_stream(
        &self,
        thread_id: &str,
        stream_id: &str,
    ) -> Result<Vec<AgentOutputRow>, AgentOutputError> {
        validate_required("thread_id", thread_id, MAX_ID_CHARS)?;
        validate_required("stream_id", stream_id, MAX_ID_CHARS)?;
        let conn = open_user_db(&self.user_root)?;
        repository::list_by_stream(&conn, thread_id, stream_id).map_err(Into::into)
    }

    /// 按 id 取一条产物（手机随行下载用）；不存在为 `None`。
    pub fn get(&self, id: &str) -> Result<Option<AgentOutputRow>, AgentOutputError> {
        validate_required("id", id, MAX_ID_CHARS)?;
        let conn = open_user_db(&self.user_root)?;
        repository::get_by_id(&conn, id).map_err(Into::into)
    }

    /// 清除实际文件已经不存在的索引行；供显式产物清理完成后维持生命周期一致。
    pub fn prune_missing(&self) -> Result<u64, AgentOutputError> {
        let mut conn = open_user_db(&self.user_root)?;
        let missing = repository::list_ids_and_paths(&conn)?
            .into_iter()
            .filter_map(|(id, path)| (!Path::new(&path).is_file()).then_some(id))
            .collect::<Vec<_>>();
        repository::delete_ids(&mut conn, &missing).map_err(Into::into)
    }

    /// 删除一条产物。文件是否随之删除只看库里记录的来源，不接受调用方指定，
    /// 免得一次误操作把用户工作区里被"引用 / 修改"过的原文件删掉。行不存在视为已删。
    pub fn delete(
        &self,
        id: &str,
        guard: &FileSecurityGuard,
    ) -> Result<AgentOutputDeleteResult, AgentOutputError> {
        validate_required("id", id, MAX_ID_CHARS)?;
        let mut conn = open_user_db(&self.user_root)?;
        let Some(row) = repository::get_by_id(&conn, id)? else {
            return Ok(AgentOutputDeleteResult {
                file_deleted: false,
            });
        };
        let mut file_deleted = false;
        if FILE_OWNED_SOURCES.contains(&row.source.as_str())
            && Path::new(&row.stored_path).is_file()
        {
            let resolved = guard
                .validate_path_for_thread(&row.stored_path, Some(&row.thread_id))
                .map_err(|error| AgentOutputError::Validation(error.to_string()))?;
            std::fs::remove_file(&resolved)?;
            file_deleted = true;
        }
        repository::delete_ids(&mut conn, std::slice::from_ref(&row.id))?;
        tracing::info!(
            target: "agent_output",
            output_id = %row.id,
            source = %row.source,
            file_deleted,
            "agent output deleted"
        );
        Ok(AgentOutputDeleteResult { file_deleted })
    }

    /// 后台幂等导入旧版 manifest。该兼容迁移可能包含数千个文件，禁止放在列表
    /// 查询的同步返回路径上，否则已有 SQLite 记录也会被迁移扫描阻塞。
    ///
    /// 旧 manifest 是静态遗留数据（sidecar 早已不再写入），扫一遍不会有新条目出现。
    /// 单条记录坏了（文件被挪走、路径落在受保护目录、字段超长）只跳过并 warn，
    /// 扫描结束一律标记完成：否则一条坏数据会让每次打开产物面板 / 点"加载更多"都
    /// 重新读所有 manifest、逐条 stat 并写 SQLite，与对话落盘争锁。
    pub fn import_all_manifests_once(
        &self,
        guard: &FileSecurityGuard,
    ) -> Result<(), AgentOutputError> {
        if self.legacy_import_done()? {
            return Ok(());
        }
        let mut skipped = 0usize;
        for thread_id in manifest::thread_ids(&self.conversations_dir)? {
            match self.import_thread_manifest(&thread_id, guard) {
                Ok(count) => skipped += count,
                Err(error) => {
                    skipped += 1;
                    tracing::warn!(
                        target: "agent_output",
                        thread_id_len = thread_id.len(),
                        code = error.code(),
                        "skipping unreadable legacy manifest: {error}"
                    );
                }
            }
        }
        let conn = open_user_db(&self.user_root)?;
        runtime_set(&conn, LEGACY_IMPORT_STATE_KEY, LEGACY_IMPORT_STATE_DONE)?;
        if skipped > 0 {
            tracing::warn!(
                target: "agent_output",
                skipped,
                "legacy output manifest import finished with skipped entries"
            );
        }
        Ok(())
    }

    fn legacy_import_done(&self) -> Result<bool, AgentOutputError> {
        let conn = open_user_db(&self.user_root)?;
        Ok(runtime_get(&conn, LEGACY_IMPORT_STATE_KEY)?.as_deref()
            == Some(LEGACY_IMPORT_STATE_DONE))
    }

    /// 导入单个 thread 的旧 manifest；返回被跳过的坏条目数。manifest 本身读不出来才报错。
    fn import_thread_manifest(
        &self,
        thread_id: &str,
        guard: &FileSecurityGuard,
    ) -> Result<usize, AgentOutputError> {
        let mut skipped = 0usize;
        for legacy in manifest::read_thread(&self.conversations_dir, thread_id)? {
            if legacy.stored_path.is_empty() {
                continue;
            }
            let path =
                manifest::resolve_path(&self.conversations_dir, thread_id, &legacy.stored_path);
            if !path.is_file() {
                skipped += 1;
                tracing::warn!(
                    target: "agent_output",
                    thread_id_len = thread_id.len(),
                    stored_path_len = legacy.stored_path.len(),
                    "skipping missing legacy output"
                );
                continue;
            }
            let source = if ALLOWED_SOURCES.contains(&legacy.source.as_str()) {
                legacy.source
            } else {
                SOURCE_IMPORT.to_string()
            };
            let request = AgentOutputRecordRequest {
                idempotency_key: legacy_key(thread_id, &legacy.id, &legacy.stored_path),
                path: path.to_string_lossy().to_string(),
                thread_id: thread_id.to_string(),
                turn_id: legacy.turn_id,
                stream_id: None,
                tool_call_id: None,
                title: Some(legacy.title),
                description: Some(legacy.description),
                source,
                primary: legacy.primary,
            };
            if let Err(error) = self.record_at(request, guard, legacy.created_at) {
                skipped += 1;
                tracing::warn!(
                    target: "agent_output",
                    thread_id_len = thread_id.len(),
                    stored_path_len = legacy.stored_path.len(),
                    code = error.code(),
                    "skipping legacy output that failed validation: {error}"
                );
            }
        }
        Ok(skipped)
    }

    fn record_at(
        &self,
        request: AgentOutputRecordRequest,
        guard: &FileSecurityGuard,
        created_at: i64,
    ) -> Result<AgentOutputRow, AgentOutputError> {
        validate_request(&request)?;
        let resolved = guard
            .validate_path_for_thread(&request.path, Some(&request.thread_id))
            .map_err(|error| AgentOutputError::Validation(error.to_string()))?;
        let metadata = std::fs::metadata(&resolved).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                AgentOutputError::PathNotFound
            } else {
                AgentOutputError::Io(error)
            }
        })?;
        if metadata.file_type().is_dir() {
            return Err(AgentOutputError::PathIsDirectory);
        }
        if !metadata.file_type().is_file() {
            return Err(AgentOutputError::Validation(
                "path 必须指向普通文件".to_string(),
            ));
        }
        let file_name = file_name(&resolved)?;
        let file_size = i64::try_from(metadata.len()).map_err(|_| {
            AgentOutputError::Validation("文件大小超出 SQLite INTEGER 范围".to_string())
        })?;
        let mime_type = mime_for_path(&resolved);
        let title = request.title.as_deref().unwrap_or_default();
        let description = request.description.as_deref().unwrap_or_default();
        let stream_id = non_empty(request.stream_id.as_deref());
        let tool_call_id = non_empty(request.tool_call_id.as_deref());
        let id = uuid::Uuid::new_v4().to_string();
        // `validate_path` 返回的是 canonicalize 结果，Windows 上带 `\\?\` 前缀。
        // 这一列会被前端拿去拼 `file://` URL 和交给 explorer，落库前必须去掉。
        let stored_path = external_string(&resolved);
        let conn = open_user_db(&self.user_root)?;
        let workspace_uuid = repository::workspace_for_thread(&conn, &request.thread_id)?;
        let item = NewAgentOutput {
            id: &id,
            idempotency_key: &request.idempotency_key,
            workspace_uuid: workspace_uuid.as_deref(),
            thread_id: &request.thread_id,
            turn_id: &request.turn_id,
            stream_id,
            tool_call_id,
            file_name: &file_name,
            stored_path: &stored_path,
            file_size,
            mime_type,
            title,
            description,
            source: &request.source,
            primary: request.primary,
            created_at,
        };
        let (row, inserted) = repository::insert_idempotent(&conn, &item)?;
        if inserted {
            tracing::info!(
                target: "agent_output",
                output_id = %row.id,
                thread_id_len = row.thread_id.len(),
                source = %row.source,
                "agent output recorded"
            );
        }
        Ok(row)
    }
}

fn validate_request(request: &AgentOutputRecordRequest) -> Result<(), AgentOutputError> {
    validate_required(
        "idempotency_key",
        &request.idempotency_key,
        MAX_IDEMPOTENCY_KEY_CHARS,
    )?;
    validate_required("thread_id", &request.thread_id, MAX_ID_CHARS)?;
    validate_optional("turn_id", Some(&request.turn_id), MAX_ID_CHARS)?;
    validate_optional("stream_id", request.stream_id.as_deref(), MAX_ID_CHARS)?;
    validate_optional(
        "tool_call_id",
        request.tool_call_id.as_deref(),
        MAX_ID_CHARS,
    )?;
    validate_optional("title", request.title.as_deref(), MAX_TITLE_CHARS)?;
    validate_optional(
        "description",
        request.description.as_deref(),
        MAX_DESCRIPTION_CHARS,
    )?;
    validate_required("source", &request.source, MAX_SOURCE_CHARS)?;
    if !ALLOWED_SOURCES.contains(&request.source.as_str()) {
        return Err(AgentOutputError::Validation(
            "source 不在允许枚举中".to_string(),
        ));
    }
    Ok(())
}

pub(super) fn validate_required(
    field: &str,
    value: &str,
    max_chars: usize,
) -> Result<(), AgentOutputError> {
    if value.trim().is_empty() {
        return Err(AgentOutputError::Validation(format!("{field} 不能为空")));
    }
    validate_optional(field, Some(value), max_chars)
}

fn validate_optional(
    field: &str,
    value: Option<&str>,
    max_chars: usize,
) -> Result<(), AgentOutputError> {
    if value.is_some_and(|text| text.chars().count() > max_chars) {
        return Err(AgentOutputError::Validation(format!(
            "{field} 超过 {max_chars} 字符"
        )));
    }
    Ok(())
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.filter(|text| !text.is_empty())
}

fn file_name(path: &Path) -> Result<String, AgentOutputError> {
    path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .ok_or_else(|| AgentOutputError::Validation("path 缺少有效文件名".to_string()))
}

pub(super) fn mime_for_path(path: &Path) -> &'static str {
    path.extension()
        .and_then(|value| value.to_str())
        .and_then(crate::media_types::media_type_for_extension)
        .unwrap_or(UNKNOWN_MIME_TYPE)
}

fn legacy_key(thread_id: &str, id: &str, stored_path: &str) -> String {
    if !id.is_empty() {
        return format!("manifest:{thread_id}:{id}");
    }
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    thread_id.hash(&mut hasher);
    stored_path.hash(&mut hasher);
    format!("manifest:{:016x}", hasher.finish())
}
