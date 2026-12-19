//! agent 浏览器的 profile 目录约定。
//!
//! - 登录态共享开：`{user_root}/agent_browser/shared/edge/`，Cookie 与用户内嵌
//!   浏览器双向同步（见 [`super::cookies`]）；
//! - 登录态共享关：`{user_root}/browser_identities/agent/edge/`，与用户身份目录
//!   并列，只放 agent 自有账号。
//!
//! - 外部任务会话（Q315 / Q396，不论登录态模式）：`{user_root}/agent_browser/external/edge/<thread>`，
//!   空白、不与内嵌浏览器同步；每次启动前清空，会话关停时删除（见 `edge::isolation`）。
//!
//! 每个 thread 在上述根目录下再各占一个子目录（Edge 一个进程一个 user-data-dir）。

use std::path::{Path, PathBuf};

/// 共享 profile 根目录名。
pub const SHARED_DIR: &str = "agent_browser";
/// agent 独立身份 id（与 `browser_identities/<id>` 目录并列）。
pub const AGENT_IDENTITY_ID: &str = "agent";
/// 外部任务会话独立 profile 的目录名（在 [`SHARED_DIR`] 下）。
pub const EXTERNAL_DIR: &str = "external";
/// 用户内嵌浏览器的默认身份 id（`browser_identities/default`）：与前端
/// `browserIdentityConstants.ts::DEFAULT_BROWSER_IDENTITY_ID` 严格一致（改名需同步两处）。
/// `commands::browser_identity` 经 `pub use` 沿用本常量。
pub const DEFAULT_IDENTITY_ID: &str = "default";

/// 外部任务会话的独立 profile 目录（按 thread 分开，因为 Edge 一个进程独占一个目录）。
pub fn external_profile_dir(user_root: &Path, thread_id: &str) -> PathBuf {
    user_root
        .join(SHARED_DIR)
        .join(EXTERNAL_DIR)
        .join("edge")
        .join(super::edge::scripts::sanitize_dir_name(thread_id))
}

/// 按当前「登录态共享」开关解析 Edge profile 根目录。
pub fn edge_profile_root(user_root: &Path) -> PathBuf {
    let sharing = super::settings::read_login_sharing(user_root);
    edge_profile_root_for(user_root, sharing)
}

/// 纯函数版本：显式传入开关。
pub fn edge_profile_root_for(user_root: &Path, login_sharing: bool) -> PathBuf {
    if login_sharing {
        user_root.join(SHARED_DIR).join("shared").join("edge")
    } else {
        user_root
            .join("browser_identities")
            .join(AGENT_IDENTITY_ID)
            .join("edge")
    }
}

/// 给定的 profile 根目录是否处于「登录态共享」态。
///
/// macOS 的 agent 后台浏览器没有 user-data-dir 可用（WKWebView 用
/// `WKWebsiteDataStore` 而不是目录），只能靠 [`edge_profile_root_for`] 的产物反推该
/// 用哪个 data store。判定依据放在本模块，与生成路径的函数贴在一起，避免约定散落。
pub fn is_shared_profile_root(root: &Path) -> bool {
    // 独立身份走 `browser_identities/agent/...`，共享走 `agent_browser/shared/...`。
    !root
        .components()
        .any(|c| c.as_os_str() == AGENT_IDENTITY_ID)
}

/// 关闭共享时清空共享 profile（防止用户 Cookie 残留在 agent 可达的目录）。
/// 目录不存在视为成功。
pub fn purge_shared_profile(user_root: &Path) -> std::io::Result<()> {
    let dir = edge_profile_root_for(user_root, true);
    match std::fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_and_agent_roots_differ() {
        let root = Path::new("C:/u");
        let shared = edge_profile_root_for(root, true);
        let agent = edge_profile_root_for(root, false);
        assert!(shared.ends_with(Path::new("agent_browser/shared/edge")));
        assert!(agent.ends_with(Path::new("browser_identities/agent/edge")));
        assert_ne!(shared, agent);
        let external = external_profile_dir(root, "thread:1");
        assert!(external.ends_with(Path::new("agent_browser/external/edge/thread-1")));
        assert!(!external.starts_with(&shared) && !external.starts_with(&agent));
    }

    /// macOS 后端据此选 data store，判反了会让「关闭登录态共享」形同虚设。
    #[test]
    fn detects_sharing_from_profile_root() {
        let root = Path::new("/u");
        assert!(is_shared_profile_root(&edge_profile_root_for(root, true)));
        assert!(!is_shared_profile_root(&edge_profile_root_for(root, false)));
    }

    #[test]
    fn purge_missing_dir_is_ok() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(purge_shared_profile(tmp.path()).is_ok());
        let dir = edge_profile_root_for(tmp.path(), true);
        std::fs::create_dir_all(dir.join("t1")).unwrap();
        std::fs::write(dir.join("t1").join("Cookies"), b"x").unwrap();
        assert!(purge_shared_profile(tmp.path()).is_ok());
        assert!(!dir.exists());
    }
}
