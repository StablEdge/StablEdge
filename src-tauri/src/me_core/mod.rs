//! 本地模型核心（StablEdge Me，总对齐稿 v0.3 §4.3～§4.5、D3；组件化见对齐稿 v0.1 §9）。
//!
//! 12-09 起 me-core 不再是独立进程：MH 作为 Python 包（`stabledge_mh`）跑在 sidecar 里，
//! 宿主经 sidecar 的私有管道调它（[`channel`]）。宿主这边只剩：
//! - 状态：sidecar 握手带来的组件初始化结果、界面「重试」（[`lifecycle`]）；
//! - 配置代调：白名单 + 管道方法 `me.config.request`（`config_proxy`）；
//! - Key：只写钥匙串，明文不交给任何进程，出口代填时现取（`keys`）；
//! - 地址表：Key 的来源信任表和本机服务源地址表，宿主自己保管（`origins`）；
//! - MH 随包数据：鉴权方式、预设地址与探测地址，只读（[`me_data`]）；
//! - 记忆维护的用量对账：按调用编号拉回用量行（[`memory_usage`]，Q-554），调用前读生效配置版本
//!   和核心支不支持版本检查（[`memory_revision`]，Q-554b），以及单模型生效视图（[`memory_model`]，含一次调用的
//!   上游请求数上限）；
//! - 出口放行：按两张表和随包数据判断填不填 Key、放宽到哪（`upstream_policy`），
//!   经 `upstream_authority` 装进通用层的代填扩展点；
//! - [`commands`]：界面用的命令（两个形态都注册，团队版回 `ME_CORE_UNAVAILABLE`）；
//!   Me 的实现在 `ops`，终端桥 `tui_bridge/me_core.rs` 共用。
//!
//! - 管道接入：生命周期订阅、按代际装卸通道（`pipe_link`）。
//!
//! 实现只在 `me` 构建里编译；`commands` 只在图形版（`gui`）里编。

#[cfg(feature = "me")]
mod captable;
#[cfg(feature = "me")]
pub(crate) mod channel;
#[cfg(feature = "gui")]
pub(crate) mod commands;
#[cfg(feature = "me")]
mod config_proxy;
#[cfg(feature = "me")]
mod keys;
#[cfg(feature = "me")]
pub(crate) mod lifecycle;
#[cfg(feature = "me")]
pub(crate) mod me_data;
#[cfg(feature = "me")]
#[allow(dead_code)] // Q-554b：记忆框架合齐时接调用方。
pub(crate) mod memory_model;
#[cfg(feature = "me")]
#[allow(dead_code)] // Q-554b：记忆框架合齐时接调用方。
pub(crate) mod memory_revision;
#[cfg(feature = "me")]
#[allow(dead_code)] // Q-554：记忆框架合齐时接调用方。
pub(crate) mod memory_usage;
#[cfg(feature = "me")]
pub(crate) mod ops;
#[cfg(feature = "me")]
mod origins;
#[cfg(feature = "me")]
mod pipe_link;
#[cfg(feature = "me")]
mod secrets;
mod status;
mod types;
#[cfg(feature = "me")]
mod upstream_authority;
#[cfg(feature = "me")]
mod upstream_policy;

#[cfg(feature = "me")]
pub(crate) use types::MeCoreConfigRequest;
pub(crate) use types::HOST_EVENTS;

/// 每次拉起 sidecar 前调（`state::sidecar_runtime::startup`），返回 spawn 时额外给的环境变量。
///
/// Me：首次调用时装出口代填实现、订阅管道生命周期（[`attach_sidecar`]，进程内只做一次；没装时带 Key 的
/// 出站一律拒）；环境变量给组件的数据目录 `<user_root>/me-core`（绝对路径，sidecar 里
/// `mh_boot.boot_from_env` 读），以及随包能力表的路径（[`captable`]）。团队版什么都不做，返回空。
pub(crate) fn prepare_sidecar(user_root: &std::path::Path) -> Vec<(String, std::ffi::OsString)> {
    #[cfg(feature = "me")]
    {
        attach_sidecar();
        let dir = crate::storage::paths_ext::me_core_dir(user_root);
        let name = crate::ipc::sidecar_pipe_session::env::ME_CORE_DIR;
        let mut env = vec![(name.to_owned(), dir.into_os_string())];
        env.extend(captable::sidecar_env());
        env
    }
    #[cfg(not(feature = "me"))]
    {
        let _ = user_root;
        Vec::new()
    }
}

/// 装出口代填实现、订阅管道生命周期；成功一次后不再重复。`AppState` 还没注册时记 warn、下次再试
/// （sidecar 都在注册之后才拉起，正常走不到）。
#[cfg(feature = "me")]
fn attach_sidecar() {
    static ATTACHED: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    if ATTACHED.get().is_some() {
        return;
    }
    let Some(state) = crate::host::try_app_state() else {
        tracing::warn!("me_core attach skipped: AppState not registered yet");
        return;
    };
    ATTACHED.get_or_init(|| {
        upstream_authority::install(state.account_scope.clone(), state.keyring.clone());
        pipe_link::subscribe();
    });
}

/// 组件就绪（管道接上且初始化成功）时的初始化代数；宿主侧缓存按它分条。
#[cfg(feature = "me")]
pub(crate) fn ready_generation() -> Option<u64> {
    match status::current() {
        types::CoreStatus::Ready { generation, .. } if channel::is_ready() => Some(generation),
        _ => None,
    }
}

/// 应用状态注册后调用（`GuiStateHost::start_after_register`）：登记状态广播。
/// 组件本身由 sidecar 带起，这里不拉任何进程。
#[cfg(feature = "gui")]
pub(crate) fn start<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(feature = "me")]
    status::bind_app(app.clone());
    #[cfg(not(feature = "me"))]
    let _ = app;
}
