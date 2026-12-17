#[cfg(not(feature = "me"))]
use crate::enterprise_skills::scripts::ScriptVault;
#[cfg(not(feature = "me"))]
use crate::enterprise_skills::sync::normalize_device_uuid;
use crate::ipc::constants::events::{SKILLS_REGISTRY_CHANGED, SKILL_INSTALL_PROGRESS};
#[cfg(not(feature = "me"))]
use crate::security::skill_install::carrier::{
    install_published_check, PublishFuture, PublishState,
};
use crate::security::skill_install::progress::{
    install_progress_sink, SkillInstallProgressPayload,
};
use crate::security::skill_install::SkillInstallService;
use crate::security::skill_script::{CallTempHome, SkillScriptService};
use crate::security::{ApiKeyStore, AuthManager};
use crate::state::AccountScope;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;

/// 事件经宿主接口发给所有窗口（图形版下直通 tauri `emit`），`AppState` 经宿主接口按需取。
pub(super) fn build_skill_install_service(
    config_dir: PathBuf,
    user_hash: String,
    user_root: PathBuf,
    sidecar_generation: Arc<RwLock<Option<u64>>>,
) -> Arc<SkillInstallService> {
    // 企业发布判断只属于团队版；Me 不注册，carrier 补写整体跳过。
    #[cfg(not(feature = "me"))]
    install_carrier_published_check();
    install_progress_sink(Arc::new(move |payload: SkillInstallProgressPayload| {
        let _ = crate::host::emit(SKILL_INSTALL_PROGRESS, payload);
    }));
    let emitter = Arc::new(move |payload| {
        let _ = crate::host::emit(SKILLS_REGISTRY_CHANGED, payload);
    });
    Arc::new(SkillInstallService::new(
        config_dir,
        user_hash,
        user_root.clone(),
        user_root.join(super::paths::SKILLS),
        user_root.join(super::paths::CACHE),
        sidecar_generation,
        emitter,
    ))
}

/// Skill 脚本服务；团队版另带 sealed 企业 Skill 脚本仓（与服务共享同一个 `Arc`）。
pub(super) struct SkillScripts {
    #[cfg(not(feature = "me"))]
    pub vault: Arc<ScriptVault>,
    pub service: Arc<SkillScriptService>,
}

/// sealed 企业 Skill 脚本仓与 Skill 脚本服务；服务与 `AppState` 共享同一个仓。
///
/// 密钥槽按 账号 + 设备 定位，设备标识与 api/11 上报的一致。
#[cfg(not(feature = "me"))]
pub(super) fn build_skill_scripts(
    keyring: &Arc<ApiKeyStore>,
    account_scope: &Arc<AccountScope>,
    auth: &AuthManager,
) -> SkillScripts {
    let enterprise_scripts = Arc::new(ScriptVault::new(
        keyring.clone(),
        account_scope.clone(),
        normalize_device_uuid(&auth.device_id()).unwrap_or_else(|_| auth.device_id()),
    ));
    let snapshot_base = crate::storage::data_root::skill_snapshot_base();
    let call_temp = CallTempHome::for_platform(crate::storage::data_root::sandbox_tmp_base());
    let skill_script = Arc::new(SkillScriptService::new(
        enterprise_scripts.clone(),
        snapshot_base,
        call_temp,
    ));
    SkillScripts {
        vault: enterprise_scripts,
        service: skill_script,
    }
}

/// Me：只有本地 Skill 脚本服务，没有 sealed 脚本仓。
#[cfg(feature = "me")]
pub(super) fn build_skill_scripts(
    _keyring: &Arc<ApiKeyStore>,
    _account_scope: &Arc<AccountScope>,
    _auth: &AuthManager,
) -> SkillScripts {
    let base = crate::storage::data_root::skill_snapshot_base();
    let call_temp = CallTempHome::for_platform(crate::storage::data_root::sandbox_tmp_base());
    SkillScripts {
        service: Arc::new(SkillScriptService::new(base, call_temp)),
    }
}

/// carrier 补写的企业发布判断：只用 `published_registration`。AppState 未就绪、账号已换、
/// 会话或网络失败都算 `Unknown`（本轮不写，下次再补）。
#[cfg(not(feature = "me"))]
fn install_carrier_published_check() {
    install_published_check(Arc::new(
        move |user_root: PathBuf, skill_uuid: String| -> PublishFuture {
            Box::pin(async move {
                let Some(state) = crate::host::try_app_state() else {
                    return PublishState::Unknown;
                };
                if state.user_root() != user_root {
                    return PublishState::Unknown;
                }
                match crate::enterprise_skills::inventory::published_registration(
                    state,
                    &skill_uuid,
                )
                .await
                {
                    Ok(Some(_)) => PublishState::Published,
                    Ok(None) => PublishState::NotPublished,
                    Err(_) => PublishState::Unknown,
                }
            })
        },
    ));
}
