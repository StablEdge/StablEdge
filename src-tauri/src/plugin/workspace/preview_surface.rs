//! 工作室预览界面一侧的能力判定：`storage.rs` 的预览分支与启动时回给前端的授予清单都走这里。
//!
//! 授予规则与正式安装相同，只是不弹授权页、可选项一律视为已同意、且限于预览支持名单
//! （名单在 `plugin_studio::preview_grants`，交集已在登记的授予集合里）。

use std::collections::BTreeSet;

use crate::plugin::host_permissions::{declaration, is_supported};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manifest::PluginManifest;
use crate::plugin::registry_permissions::{is_workspace_scoped_permission, records_on_workspace};

use super::{
    PluginWorkspaceError, PluginWorkspaceService, PreviewBinding, SessionRecord, SESSION_TTL_SECS,
};

/// 预览界面会话本身；有会话即拥有，不经授予集合。
pub(crate) const PREVIEW_SURFACE_CAPABILITY: &str = "ui.workspace";

/// 预览包 manifest 是否把这项能力声明在界面一侧（`workspace_id` 是预览会话的 workspace）。
/// 宿主类权限（`net.fetch` 等）只认 `worker: "host"`，与第 6、7 项的判定一致。
/// 工作区类权限与正式安装的 replace_workspace_permissions_tx 同一口径：看
/// `effective_permissions`、`is_workspace_scoped_permission` 与 `records_on_workspace`，
/// 不看 `worker` 字段。
pub(crate) fn surface_declares(
    manifest: &PluginManifest,
    capability: &str,
    workspace_id: &str,
) -> bool {
    if is_supported(capability) {
        return declaration(manifest, capability).is_some();
    }
    manifest
        .effective_permissions()
        .iter()
        .any(|permission| permission == capability)
        && is_workspace_scoped_permission(capability)
        && records_on_workspace(manifest, capability, workspace_id)
}

/// 回给前端、由前端握手时告诉插件的授予清单：`ui.workspace` 加上登记已授予且声明在界面一侧的项，
/// 按名字排序。只是告知，宿主仍逐次按登记判定。
pub(crate) fn surface_granted_capabilities(
    manifest: &PluginManifest,
    granted: &BTreeSet<String>,
    workspace_id: &str,
) -> Vec<String> {
    let mut capabilities = granted
        .iter()
        .filter(|capability| surface_declares(manifest, capability, workspace_id))
        .cloned()
        .collect::<BTreeSet<_>>();
    capabilities.insert(PREVIEW_SURFACE_CAPABILITY.to_owned());
    capabilities.into_iter().collect()
}

impl PluginWorkspaceService {
    /// `authorized_session` 的预览分支：不读注册表与授权表，只认宿主内存登记。登记作废、会话
    /// 过期或到了绝对上限即失效；能力要登记已授予，且预览包 manifest 把它声明在界面一侧。
    /// 放行的调用顺带滑动续期（见 `renew_preview_session`）。
    pub(super) fn authorize_preview_session(
        &self,
        session: SessionRecord,
        capability: &str,
        now: i64,
    ) -> Result<SessionRecord, PluginWorkspaceError> {
        let Some(preview) = &session.preview_source else {
            return Err(PluginWorkspaceError::PermissionDenied);
        };
        let binding = preview.binding.clone();
        let declared = surface_declares(binding.manifest(), capability, &session.workspace_id);
        let allowed =
            capability == PREVIEW_SURFACE_CAPABILITY || (binding.allows(capability) && declared);
        if session.expires_at < now || binding.is_revoked() || binding.outlived(now) {
            Err(PluginWorkspaceError::SessionExpired)
        } else if session.plugin_id != STUDIO_PREVIEW_PLUGIN_ID {
            Err(PluginWorkspaceError::PermissionDenied)
        } else if allowed {
            self.renew_preview_session(&session, &binding, now);
            Ok(session)
        } else {
            Err(PluginWorkspaceError::PermissionDenied)
        }
    }

    /// 与正式会话同一条续期规则（`storage.rs` 的 `authorized_session`）：剩余不足半个
    /// TTL 时续到 `now + TTL`。预览另夹在登记的绝对上限内，会话记录的到期时间从不越过它。
    fn renew_preview_session(&self, session: &SessionRecord, binding: &PreviewBinding, now: i64) {
        if session.expires_at >= now + SESSION_TTL_SECS / 2 {
            return;
        }
        let renewed = (now + SESSION_TTL_SECS).min(binding.deadline());
        if let Ok(mut sessions) = self.sessions.write() {
            if let Some(record) = sessions
                .values_mut()
                .find(|record| record.instance_id == session.instance_id)
            {
                record.expires_at = renewed;
            }
        }
    }

    /// 测试用：以注入的 `now` 对预览会话做一次界面调用的授权判定（含续期），返回判定后
    /// 会话记录里的到期时间。查找条件与 `authorized_session` 相同：实例 id 加当前账号。
    #[cfg(test)]
    pub(crate) fn preview_use_at(
        &self,
        instance_id: &str,
        capability: &str,
        now: i64,
    ) -> Result<i64, PluginWorkspaceError> {
        let find = || -> Result<SessionRecord, PluginWorkspaceError> {
            self.sessions
                .read()
                .map_err(|_| PluginWorkspaceError::Storage)?
                .values()
                .find(|record| {
                    record.instance_id == instance_id
                        && record.scope_user_hash == self.scope_user_hash()
                })
                .cloned()
                .ok_or(PluginWorkspaceError::SessionExpired)
        };
        self.authorize_preview_session(find()?, capability, now)?;
        Ok(find()?.expires_at)
    }
}

#[cfg(test)]
#[path = "preview_capability_tests.rs"]
mod capability_tests;
#[cfg(test)]
#[path = "preview_renewal_tests.rs"]
mod renewal_tests;
