//! 账号级全局工作目录状态、校验与原子持久化。

use super::db::{
    open_user_db, runtime_get, runtime_set, RUNTIME_KEY_PROJECTS_HOME,
    RUNTIME_KEY_PROJECTS_HOME_CONFIGURED,
};
use std::path::{Path, PathBuf};

#[cfg(windows)]
fn is_non_local_windows_path(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    matches!(
        path.components().next(),
        Some(Component::Prefix(prefix))
            if matches!(
                prefix.kind(),
                Prefix::UNC(_, _) | Prefix::VerbatimUNC(_, _) | Prefix::DeviceNS(_)
            )
    )
}

#[cfg(not(windows))]
fn is_non_local_windows_path(_path: &Path) -> bool {
    false
}

#[cfg(windows)]
fn system_blocked_roots() -> Vec<PathBuf> {
    let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
    [
        "Windows",
        "Program Files",
        "Program Files (x86)",
        "ProgramData",
        "$Recycle.Bin",
        "System Volume Information",
        "Recovery",
    ]
    .into_iter()
    .map(|segment| PathBuf::from(format!(r"{drive}\{segment}")))
    .collect()
}

#[cfg(not(windows))]
fn system_blocked_roots() -> Vec<PathBuf> {
    [
        "/bin",
        "/sbin",
        "/boot",
        "/proc",
        "/sys",
        "/dev",
        "/usr/bin",
        "/usr/sbin",
    ]
    .into_iter()
    .map(PathBuf::from)
    .collect()
}

#[derive(Debug, Clone)]
pub struct ProjectsHomeState {
    pub path: Option<PathBuf>,
    pub configured: bool,
    pub availability: String,
}

/// 只读加载账号级全局目录状态，不创建目录、不回填默认值。
pub fn projects_home_state(user_root: &Path) -> Result<ProjectsHomeState, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let path = runtime_get(&conn, RUNTIME_KEY_PROJECTS_HOME)
        .map_err(|e| format!("read projects_home: {e}"))?
        .map(PathBuf::from);
    let configured = runtime_get(&conn, RUNTIME_KEY_PROJECTS_HOME_CONFIGURED)
        .map_err(|e| format!("read projects_home configured: {e}"))?
        .is_some_and(|value| value == "1");
    let availability = if !configured {
        "unconfigured"
    } else if path
        .as_ref()
        .is_some_and(|value| value.is_dir() && std::fs::read_dir(value).is_ok())
    {
        "available"
    } else {
        "unavailable"
    }
    .to_owned();
    Ok(ProjectsHomeState {
        path,
        configured,
        availability,
    })
}

pub fn set_projects_home(
    user_root: &Path,
    config_dir: &Path,
    install_dir: &Path,
    path: PathBuf,
) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("GLOBAL_HOME_NOT_ABSOLUTE".to_string());
    }
    if is_non_local_windows_path(&path) {
        return Err("GLOBAL_HOME_NON_LOCAL_DENIED".to_string());
    }
    let metadata =
        std::fs::symlink_metadata(&path).map_err(|_| "GLOBAL_HOME_NOT_DIRECTORY".to_string())?;
    // 先看是不是软链接：有的系统上指向目录的软链接自身不算目录，后查会被报成「不是目录」。
    if metadata.file_type().is_symlink() {
        return Err("GLOBAL_HOME_SYMLINK_DENIED".to_string());
    }
    if !metadata.is_dir() {
        return Err("GLOBAL_HOME_NOT_DIRECTORY".to_string());
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "GLOBAL_HOME_NOT_DIRECTORY".to_string())?;
    if canonical.parent().is_none() {
        return Err("GLOBAL_HOME_SYSTEM_ROOT_DENIED".to_string());
    }
    if let Some(home) = dirs::home_dir().and_then(|value| value.canonicalize().ok()) {
        if canonical == home || home.starts_with(&canonical) {
            return Err("GLOBAL_HOME_BROAD_ROOT_DENIED".to_string());
        }
    }
    for root in [user_root, config_dir, install_dir] {
        let normalized = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        if canonical.starts_with(&normalized) || normalized.starts_with(&canonical) {
            return Err("GLOBAL_HOME_PRIVATE_PATH_DENIED".to_string());
        }
    }
    if system_blocked_roots().into_iter().any(|root| {
        let normalized = root.canonicalize().unwrap_or(root);
        canonical.starts_with(normalized)
    }) {
        return Err("GLOBAL_HOME_SYSTEM_PATH_DENIED".to_string());
    }
    if std::fs::read_dir(&canonical)
        .map_err(|_| "GLOBAL_HOME_NOT_READABLE".to_string())?
        .next()
        .is_some()
    {
        return Err("GLOBAL_HOME_NOT_EMPTY".to_string());
    }

    let mut conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("begin projects_home transaction: {e}"))?;
    runtime_set(&tx, RUNTIME_KEY_PROJECTS_HOME, &canonical.to_string_lossy())
        .map_err(|e| format!("set projects_home: {e}"))?;
    runtime_set(&tx, RUNTIME_KEY_PROJECTS_HOME_CONFIGURED, "1")
        .map_err(|e| format!("confirm projects_home: {e}"))?;
    tx.commit()
        .map_err(|e| format!("commit projects_home: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn projects_home_is_unconfigured_without_side_effects() {
        let root = tempdir().unwrap();
        let state = projects_home_state(root.path()).unwrap();
        assert!(!state.configured);
        assert!(state.path.is_none());
        assert_eq!(state.availability, "unconfigured");
    }

    #[test]
    fn set_projects_home_requires_empty_non_private_directory() {
        let root = tempdir().unwrap();
        let user_root = root.path().join("private").join("user");
        let config_root = root.path().join("private");
        let chosen = root.path().join("projects");
        std::fs::create_dir_all(&user_root).unwrap();
        std::fs::create_dir_all(&chosen).unwrap();
        set_projects_home(&user_root, &config_root, &config_root, chosen.clone()).unwrap();
        let state = projects_home_state(&user_root).unwrap();
        assert!(state.configured);
        assert_eq!(state.availability, "available");
        assert_eq!(state.path.unwrap(), chosen.canonicalize().unwrap());

        let non_empty = root.path().join("non-empty");
        std::fs::create_dir_all(&non_empty).unwrap();
        std::fs::write(non_empty.join("file.txt"), b"x").unwrap();
        assert_eq!(
            set_projects_home(&user_root, &config_root, &config_root, non_empty).unwrap_err(),
            "GLOBAL_HOME_NOT_EMPTY"
        );
        assert_eq!(
            set_projects_home(&user_root, &config_root, &config_root, config_root.clone())
                .unwrap_err(),
            "GLOBAL_HOME_PRIVATE_PATH_DENIED"
        );
    }

    #[test]
    fn configured_projects_home_reports_unavailable_without_recreating_it() {
        let root = tempdir().unwrap();
        let user_root = root.path().join("private").join("user");
        let config_root = root.path().join("private");
        let chosen = root.path().join("projects");
        std::fs::create_dir_all(&user_root).unwrap();
        std::fs::create_dir_all(&chosen).unwrap();
        set_projects_home(&user_root, &config_root, &config_root, chosen.clone()).unwrap();
        std::fs::remove_dir(&chosen).unwrap();

        let state = projects_home_state(&user_root).unwrap();
        assert_eq!(state.availability, "unavailable");
        assert!(!chosen.exists());
    }

    #[test]
    fn projects_home_is_isolated_per_account() {
        let root = tempdir().unwrap();
        let config = root.path().join("private");
        let account_a = config.join("users").join("a");
        let account_b = config.join("users").join("b");
        let home_a = root.path().join("projects-a");
        let home_b = root.path().join("projects-b");
        for path in [&account_a, &account_b, &home_a, &home_b] {
            std::fs::create_dir_all(path).unwrap();
        }
        set_projects_home(&account_a, &config, &config, home_a.clone()).unwrap();
        set_projects_home(&account_b, &config, &config, home_b.clone()).unwrap();
        assert_eq!(
            projects_home_state(&account_a).unwrap().path.unwrap(),
            home_a.canonicalize().unwrap()
        );
        assert_eq!(
            projects_home_state(&account_b).unwrap().path.unwrap(),
            home_b.canonicalize().unwrap()
        );
    }

    #[test]
    fn projects_home_rejects_broad_and_filesystem_root_paths() {
        let root = tempdir().unwrap();
        let config = root.path().join("private");
        let user = config.join("user");
        std::fs::create_dir_all(&user).unwrap();
        if let Some(home) = dirs::home_dir() {
            assert_eq!(
                set_projects_home(&user, &config, &config, home).unwrap_err(),
                "GLOBAL_HOME_BROAD_ROOT_DENIED"
            );
        }
        let filesystem_root = root.path().ancestors().last().unwrap().to_path_buf();
        assert_eq!(
            set_projects_home(&user, &config, &config, filesystem_root).unwrap_err(),
            "GLOBAL_HOME_SYSTEM_ROOT_DENIED"
        );
        #[cfg(windows)]
        let blocked_system_path = PathBuf::from(format!(
            r"{}\Windows",
            std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string())
        ));
        #[cfg(not(windows))]
        let blocked_system_path = PathBuf::from("/usr/bin");
        if blocked_system_path.is_dir() {
            assert_eq!(
                set_projects_home(&user, &config, &config, blocked_system_path).unwrap_err(),
                "GLOBAL_HOME_SYSTEM_PATH_DENIED"
            );
        }
    }

    #[test]
    fn projects_home_rejects_symlink_directory_when_supported() {
        let root = tempdir().unwrap();
        let config = root.path().join("private");
        let user = config.join("user");
        let target = root.path().join("target");
        let link = root.path().join("link");
        std::fs::create_dir_all(&user).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        let file = root.path().join("file.txt");
        std::fs::write(&file, b"x").unwrap();
        assert_eq!(
            set_projects_home(&user, &config, &config, file).unwrap_err(),
            "GLOBAL_HOME_NOT_DIRECTORY"
        );
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &link).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_dir(&target, &link).is_err() {
            return;
        }
        assert_eq!(
            set_projects_home(&user, &config, &config, link).unwrap_err(),
            "GLOBAL_HOME_SYMLINK_DENIED"
        );
    }
}
