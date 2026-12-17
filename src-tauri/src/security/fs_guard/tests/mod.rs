use super::*;
use crate::security::user_config::AccessScope;
use tempfile::tempdir;

mod account_kb;
mod atomic_write;
mod browser_file;
mod decision;
mod io;
mod path;
mod scope;
mod subagent_report;
mod terminal_log;
mod terminal_log_policy;
mod thread_access;

/// Build a `Restricted`-scope guard whose only allowed roots are the
/// supplied user_root + knowledge_base. Conversations dir is provisioned
/// inside user_root.
pub(super) fn make_restricted_guard(
    user_root: &Path,
    kb_path: &Path,
    conversations_dir: &Path,
) -> FileSecurityGuard {
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = kb_path.to_path_buf();
    config.workspace_paths = Vec::new();
    let mut guard = FileSecurityGuard::new(&config, user_root, conversations_dir);
    guard.set_workspace_runtime(user_root.join("projects"), None, true);
    guard
}

/// 造一份"user_root 位于应用数据目录之内"的正式安装包布局。
///
/// `ProductScope::detect()` 读真实进程环境，测试里必须替换掉，否则临时目录
/// 永远落在真实 `%AppData%\StablEdge` 之外，收窄规则根本不会被触发。
pub(super) fn guard_with_app_data_layout(
    app_data: &Path,
    user_root: &Path,
    plugin_studio_enabled: bool,
) -> FileSecurityGuard {
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = kb;
    config.plugin_studio_enabled = plugin_studio_enabled;
    let mut guard = FileSecurityGuard::new(&config, user_root, &conv);
    guard.product_scope = crate::security::product_scope::ProductScope::from_roots(
        vec![FileSecurityGuard::norm(&app_data.join("bin"))],
        vec![(FileSecurityGuard::norm(app_data), ProductRootKind::AppData)],
    );
    guard.refresh_mode_grants();
    guard
}
