use super::{
    PluginWorkspaceAgentTriggerAuditRequest, PluginWorkspaceContextSnapshot, PluginWorkspaceError,
    PluginWorkspaceService,
};

const MAX_CONTEXT_BYTES: usize = 64 * 1024;
const MAX_CONTEXT_DEPTH: usize = 16;
const CONTEXT_RATE_WINDOW_SECS: i64 = 60;
/// 每实例每分钟 `context.publish` 上限。原 30 次按“用户手动操作”标定，Agent 一次
/// 生成一棵几十节点的思维导图、插件又逐动作 publish 时第 31 次起全部限流，随后每次
/// `invoke_action` 都因 version 不涨被判未生效。240（平均 4 次/秒）足以覆盖一棵中等
/// 规模树的逐动作写入；binding prompt 同时引导模型合并 mutation、一次 publish。
pub(crate) const MAX_CONTEXT_PUBLISHES_PER_WINDOW: u32 = 240;
/// 每实例每分钟 `get_context` 上限。只读证据链（写前读 + 写后读）每次写至少两读，
/// 与 publish 上限同步放宽。
pub(crate) const MAX_CONTEXT_READS_PER_WINDOW: u32 = 600;

impl PluginWorkspaceService {
    pub fn audit_agent_trigger(
        &self,
        request: &PluginWorkspaceAgentTriggerAuditRequest,
    ) -> Result<(), PluginWorkspaceError> {
        let session = self.authorized_session(&request.instance_id, "agent.trigger")?;
        tracing::info!(
            event = "plugin_agent_triggered",
            plugin_id = %session.plugin_id,
            workspace_id = %session.workspace_id,
            instance_id = %request.instance_id,
            trigger_id = %request.trigger_id,
            thread_id = %request.thread_id,
            has_capture = request.has_capture,
            "plugin initiated an Agent turn"
        );
        Ok(())
    }

    pub fn publish_context(
        &self,
        instance_id: &str,
        context_json: &str,
    ) -> Result<PluginWorkspaceContextSnapshot, PluginWorkspaceError> {
        let (value, normalized) = validate_context_json(context_json)?;
        self.authorized_session(instance_id, "agent.context")?;

        let now = chrono::Utc::now().timestamp();
        let mut sessions = self
            .sessions
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let record = sessions
            .values_mut()
            .find(|record| record.instance_id == instance_id && record.expires_at >= now)
            .ok_or(PluginWorkspaceError::SessionExpired)?;
        if now.saturating_sub(record.context_rate_window_started_at) >= CONTEXT_RATE_WINDOW_SECS {
            record.context_rate_window_started_at = now;
            record.context_rate_count = 0;
        }
        if record.context_rate_count >= MAX_CONTEXT_PUBLISHES_PER_WINDOW {
            return Err(PluginWorkspaceError::RateLimited);
        }
        record.context_rate_count += 1;
        let version = record
            .context
            .as_ref()
            .map_or(1, |snapshot| snapshot.version.saturating_add(1));
        record.context = Some(super::SessionContextSnapshot {
            version,
            value,
            updated_at: now,
            size_bytes: normalized.len() as u64,
        });
        Ok(PluginWorkspaceContextSnapshot {
            version,
            context_json: normalized,
            updated_at: now,
            size_bytes: record
                .context
                .as_ref()
                .map_or(0, |snapshot| snapshot.size_bytes),
        })
    }

    pub fn get_context(
        &self,
        instance_id: &str,
    ) -> Result<Option<PluginWorkspaceContextSnapshot>, PluginWorkspaceError> {
        self.authorized_session(instance_id, "agent.context")?;
        let now = chrono::Utc::now().timestamp();
        // 只读路径只拿 read 锁：读计数在原子量上完成，不与 `publish_context` 抢写锁，
        // 多个实例 / 写前读的 `get_context` 才能真正并行。
        let sessions = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let record = sessions
            .values()
            .find(|record| record.instance_id == instance_id && record.expires_at >= now)
            .ok_or(PluginWorkspaceError::SessionExpired)?;
        if !record.context_read_rate.try_acquire(
            now,
            CONTEXT_RATE_WINDOW_SECS,
            MAX_CONTEXT_READS_PER_WINDOW,
        ) {
            return Err(PluginWorkspaceError::ReadRateLimited);
        }
        record
            .context
            .as_ref()
            .map(|snapshot| {
                Ok(PluginWorkspaceContextSnapshot {
                    version: snapshot.version,
                    context_json: serde_json::to_string(&snapshot.value)
                        .map_err(|_| PluginWorkspaceError::Storage)?,
                    updated_at: snapshot.updated_at,
                    size_bytes: snapshot.size_bytes,
                })
            })
            .transpose()
    }

    pub(crate) fn context_version(&self, instance_id: &str) -> Result<u64, PluginWorkspaceError> {
        let now = chrono::Utc::now().timestamp();
        let sessions = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let record = sessions
            .values()
            .find(|record| record.instance_id == instance_id && record.expires_at >= now)
            .ok_or(PluginWorkspaceError::SessionExpired)?;
        Ok(record.context.as_ref().map_or(0, |context| context.version))
    }

    pub fn validate_agent_binding(
        &self,
        instance_id: &str,
        plugin_id: &str,
        workspace_id: &str,
        snapshot_version: u64,
        skill_name: &str,
    ) -> Result<(), PluginWorkspaceError> {
        let session = self.authorized_session(instance_id, "agent.context")?;
        if session.plugin_id != plugin_id
            || session.workspace_id != workspace_id
            || skill_name != format!("plugin.{plugin_id}")
            || session
                .context
                .as_ref()
                .is_none_or(|context| context.version < snapshot_version)
        {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        let plugin = self
            .registry
            .get(plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .ok_or(PluginWorkspaceError::NotFound)?;
        if super::super::skill::skill_entrypoint(&plugin.manifest).is_none() {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        Ok(())
    }

    pub fn validate_workspace_session(
        &self,
        instance_id: &str,
        plugin_id: &str,
        workspace_id: &str,
    ) -> Result<(), PluginWorkspaceError> {
        let session = self.authorized_session(instance_id, "ui.workspace")?;
        if session.plugin_id != plugin_id || session.workspace_id != workspace_id {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        Ok(())
    }

    pub fn request_invoke_action(
        &self,
        instance_id: &str,
        event: &str,
        payload: serde_json::Value,
        thread_id: Option<&str>,
        stream_id: Option<&str>,
    ) -> Result<String, PluginWorkspaceError> {
        let session = self.authorized_session(instance_id, "agent.events")?;
        let sessions = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let active = sessions.values().any(|record| {
            record.instance_id == instance_id
                && record.plugin_id == session.plugin_id
                && record.workspace_id == session.workspace_id
                && record.expires_at >= chrono::Utc::now().timestamp()
        });
        if !active {
            return Err(PluginWorkspaceError::SessionExpired);
        }
        tracing::info!(
            event = "plugin_workspace_action_invoked",
            plugin_id = %session.plugin_id,
            workspace_id = %session.workspace_id,
            instance_id = %instance_id,
            action_event = %event,
            "plugin workspace action audit"
        );
        let result = self.request_emit(
            &session.plugin_id,
            &session.workspace_id,
            event,
            payload,
            Some(instance_id),
        );
        let now = chrono::Utc::now().timestamp();
        let request_id = uuid::Uuid::new_v4().to_string();
        if let Ok(conn) = crate::storage::db::open_user_db(&self.user_root()) {
            let _ = conn.execute(
                "INSERT INTO plugin_agent_request(request_id,plugin_id,workspace_id,instance_id,\
                 thread_id,stream_id,status,error_code,created_at,updated_at) \
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)",
                rusqlite::params![
                    request_id,
                    session.plugin_id,
                    session.workspace_id,
                    instance_id,
                    thread_id,
                    stream_id,
                    if result.is_ok() {
                        "action_invoked"
                    } else {
                        "action_failed"
                    },
                    result.as_ref().err().map(|error| error.to_string()),
                    now,
                ],
            );
        }
        tracing::info!(
            event = "plugin_workspace_action_dispatched",
            plugin_id = %session.plugin_id,
            workspace_id = %session.workspace_id,
            instance_id = %instance_id,
            action_event = %event,
            dispatched = result.is_ok(),
            "plugin workspace action audit"
        );
        result.map(|_| request_id)
    }

    pub(crate) fn record_action_outcome(
        &self,
        request_id: &str,
        status: &str,
        error_code: Option<&str>,
    ) {
        if let Ok(conn) = crate::storage::db::open_user_db(&self.user_root()) {
            let _ = conn.execute(
                "UPDATE plugin_agent_request SET status=?2,error_code=?3,updated_at=?4 \
                 WHERE request_id=?1",
                rusqlite::params![
                    request_id,
                    status,
                    error_code,
                    chrono::Utc::now().timestamp()
                ],
            );
        }
    }
}

fn validate_context_json(
    context_json: &str,
) -> Result<(serde_json::Value, String), PluginWorkspaceError> {
    if context_json.len() > MAX_CONTEXT_BYTES {
        return Err(context_too_large(context_json.len()));
    }
    let value: serde_json::Value =
        serde_json::from_str(context_json).map_err(|_| PluginWorkspaceError::UnsafePath)?;
    if !value.is_object() || json_depth(&value) > MAX_CONTEXT_DEPTH {
        return Err(PluginWorkspaceError::UnsafePath);
    }
    let normalized = serde_json::to_string(&value).map_err(|_| PluginWorkspaceError::UnsafePath)?;
    if normalized.len() > MAX_CONTEXT_BYTES {
        return Err(context_too_large(normalized.len()));
    }
    Ok((value, normalized))
}

fn context_too_large(actual_bytes: usize) -> PluginWorkspaceError {
    PluginWorkspaceError::ContextTooLarge {
        actual_bytes: actual_bytes as u64,
        limit_bytes: MAX_CONTEXT_BYTES as u64,
    }
}

fn json_depth(value: &serde_json::Value) -> usize {
    match value {
        serde_json::Value::Array(values) => {
            1 + values.iter().map(json_depth).max().unwrap_or_default()
        }
        serde_json::Value::Object(values) => {
            1 + values.values().map(json_depth).max().unwrap_or_default()
        }
        _ => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::super::ContextReadRate;
    use super::*;

    #[test]
    fn publish_limit_covers_a_medium_mindmap_written_action_by_action() {
        // 一棵约 40 节点的树逐动作写入 + 每动作 publish 一次，必须不触发写限流；
        // 读证据链（写前 + 写后各读一次）同样要放得下。
        let nodes_per_medium_mindmap: u32 = std::hint::black_box(40);
        assert!(MAX_CONTEXT_PUBLISHES_PER_WINDOW >= 4 * nodes_per_medium_mindmap);
        assert!(
            MAX_CONTEXT_READS_PER_WINDOW
                >= 2 * std::hint::black_box(MAX_CONTEXT_PUBLISHES_PER_WINDOW)
        );
    }

    #[test]
    fn read_rate_counter_limits_within_window_and_resets_after_it() {
        let rate = ContextReadRate::new(1_000);
        for _ in 0..3 {
            assert!(rate.try_acquire(1_000, 60, 3));
        }
        assert!(!rate.try_acquire(1_010, 60, 3));
        // 被拒绝的尝试不能把计数继续推高，否则窗口内永远无法恢复。
        assert!(!rate.try_acquire(1_020, 60, 3));
        // 窗口滚过后重新计数。
        assert!(rate.try_acquire(1_060, 60, 3));
        assert!(rate.try_acquire(1_061, 60, 3));
    }

    #[test]
    fn read_rate_counter_is_shared_across_record_clones() {
        let rate = ContextReadRate::new(0);
        let clone = std::sync::Arc::clone(&rate);
        assert!(rate.try_acquire(0, 60, 1));
        assert!(!clone.try_acquire(0, 60, 1));
    }

    #[test]
    fn read_and_write_rate_limits_are_distinct_errors() {
        assert_ne!(
            PluginWorkspaceError::RateLimited.to_string(),
            PluginWorkspaceError::ReadRateLimited.to_string()
        );
    }

    #[test]
    fn context_depth_counts_nested_containers() {
        let value = serde_json::json!({"a": [{"b": true}]});
        assert_eq!(json_depth(&value), 4);
    }

    #[test]
    fn context_limit_is_sixty_four_kibibytes() {
        assert_eq!(MAX_CONTEXT_BYTES, 65_536);
    }

    #[test]
    fn context_requires_json_object() {
        assert!(matches!(
            validate_context_json("[1,2,3]"),
            Err(PluginWorkspaceError::UnsafePath)
        ));
    }

    #[test]
    fn context_rejects_excessive_depth_and_size() {
        let mut nested = "true".to_string();
        for _ in 0..MAX_CONTEXT_DEPTH {
            nested = format!(r#"{{"next":{nested}}}"#);
        }
        assert!(matches!(
            validate_context_json(&nested),
            Err(PluginWorkspaceError::UnsafePath)
        ));

        let oversized = format!(r#"{{"value":"{}"}}"#, "x".repeat(MAX_CONTEXT_BYTES));
        assert!(matches!(
            validate_context_json(&oversized),
            Err(PluginWorkspaceError::ContextTooLarge {
                actual_bytes,
                limit_bytes,
            }) if actual_bytes == oversized.len() as u64
                && limit_bytes == MAX_CONTEXT_BYTES as u64
        ));
    }
}
