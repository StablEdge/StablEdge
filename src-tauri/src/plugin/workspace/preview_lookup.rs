//! 按实例 id 或「当前预览」取工作室预览的宿主内存登记（[`PreviewBinding`]）。
//!
//! Worker、宿主服务与联网的预览分支都从这里拿登记：只认以保留 id 签发、属于当前账号、
//! 没过期、登记也没作废的预览会话；普通插件会话、已关闭或已作废的预览一律查不到。

use std::sync::Arc;

use super::{PluginWorkspaceService, PreviewBinding, SessionRecord};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;

impl PluginWorkspaceService {
    /// `instance_id` 是一个仍有效的预览会话时返回它的登记，否则返回 `None`。
    pub(crate) fn preview_binding_for_instance(
        &self,
        instance_id: &str,
    ) -> Option<Arc<PreviewBinding>> {
        let now = chrono::Utc::now().timestamp();
        self.live_preview_binding(now, |record| record.instance_id == instance_id)
    }

    /// 测试用：同 [`Self::preview_binding_for_instance`]，只是时间由调用方注入。
    #[cfg(test)]
    pub(crate) fn preview_binding_for_instance_at(
        &self,
        instance_id: &str,
        now: i64,
    ) -> Option<Arc<PreviewBinding>> {
        self.live_preview_binding(now, |record| record.instance_id == instance_id)
    }

    /// 当前账号下仍有效的预览登记。宿主同一时刻只留一份预览（新预览开始前先收掉旧的），
    /// Worker 发起的宿主调用不带实例 id 时用它。
    pub(crate) fn current_preview_binding(&self) -> Option<Arc<PreviewBinding>> {
        let now = chrono::Utc::now().timestamp();
        self.live_preview_binding(now, |_| true)
    }

    /// 到了绝对上限的登记与过期会话同样查不到（见 [`PreviewBinding::outlived`]）。
    fn live_preview_binding(
        &self,
        now: i64,
        matches: impl Fn(&SessionRecord) -> bool,
    ) -> Option<Arc<PreviewBinding>> {
        let scope_user_hash = self.scope_user_hash();
        let sessions = self.sessions.read().ok()?;
        sessions
            .values()
            .filter(|record| matches(record))
            .find_map(|record| {
                let preview = record.preview_source.as_ref()?;
                let live = record.plugin_id == STUDIO_PREVIEW_PLUGIN_ID
                    && record.scope_user_hash == scope_user_hash
                    && record.expires_at >= now
                    && !preview.binding.outlived(now)
                    && !preview.binding.is_revoked();
                live.then(|| preview.binding.clone())
            })
    }
}
