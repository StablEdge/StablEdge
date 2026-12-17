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
//!
//! - Linux 上用户看得见的专用 Chrome（`edge::shared_chrome`）：
//!   `{user_root}/agent_browser/shared/chrome/`，全应用一个，不按 thread 分。它是用户自己的浏览器，
//!   关掉「登录态共享」时不清（见 [`purge_shared_profile`]，那里只删并列的 `edge/`）。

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

/// 专用 Chrome 的资料目录（固定一个，和共享开关无关）。只有 Linux 上会真的在里面起浏览器。
pub fn shared_chrome_profile_dir(user_root: &Path) -> PathBuf {
    user_root.join(SHARED_DIR).join("shared").join("chrome")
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

/// 建浏览器资料目录（连同缺的上级）。Linux 上再把这个目录收紧到只有本人能进：里面有登录 Cookie，
/// 而我们起的 Chrome 不把加密钥放进系统钥匙串（`edge::flavor::BASIC_PASSWORD_STORE_SWITCH`），
/// 靠的就是这一层目录权限。目录已经存在时同样收紧；收紧不了就报错，不在别人能读的目录里起浏览器。
pub fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        /// 只有本人可读、可写、可进。
        const PRIVATE_DIR_MODE: u32 = 0o700;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(PRIVATE_DIR_MODE))?;
    }
    Ok(())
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

    /// 专用 Chrome 的目录和后台浏览器的共享目录并列，关掉共享时不跟着被删：里面是用户自己的登录。
    #[test]
    fn the_shared_chrome_profile_survives_turning_sharing_off() {
        let tmp = tempfile::tempdir().unwrap();
        let chrome = shared_chrome_profile_dir(tmp.path());
        assert!(chrome.ends_with(Path::new("agent_browser/shared/chrome")));
        for sharing in [true, false] {
            let agent = edge_profile_root_for(tmp.path(), sharing);
            assert!(!chrome.starts_with(&agent) && !agent.starts_with(&chrome));
        }
        std::fs::create_dir_all(&chrome).unwrap();
        std::fs::write(chrome.join("Cookies"), b"x").unwrap();
        std::fs::create_dir_all(edge_profile_root_for(tmp.path(), true)).unwrap();
        assert!(purge_shared_profile(tmp.path()).is_ok());
        assert!(chrome.join("Cookies").exists());
    }

    #[test]
    fn ensure_private_dir_creates_missing_parents_and_can_run_again() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("a").join("b").join("profile");
        ensure_private_dir(&dir).unwrap();
        assert!(dir.is_dir());
        ensure_private_dir(&dir).unwrap();
        assert!(dir.is_dir());
    }

    /// 资料目录里的 Cookie 只靠目录权限保护：已有的、新建的都要收紧到只有本人能进。
    #[cfg(target_os = "linux")]
    #[test]
    fn ensure_private_dir_restricts_the_dir_to_its_owner() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |dir: &Path| std::fs::metadata(dir).unwrap().permissions().mode() & 0o777;
        let tmp = tempfile::tempdir().unwrap();
        let existing = tmp.path().join("existing");
        std::fs::create_dir(&existing).unwrap();
        std::fs::set_permissions(&existing, std::fs::Permissions::from_mode(0o755)).unwrap();
        ensure_private_dir(&existing).unwrap();
        assert_eq!(mode(&existing), 0o700);
        let created = tmp.path().join("x").join("y").join("profile");
        ensure_private_dir(&created).unwrap();
        assert_eq!(mode(&created), 0o700);
    }
}
