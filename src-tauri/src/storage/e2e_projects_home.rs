//! e2e 专用：预置账号级全局工作目录。
//!
//! 「选择全局工作目录」首登页要点系统目录对话框，webdriver 够不着，所以 e2e 数据目录覆盖
//! 生效时由宿主把全局工作目录预置为 `<e2e 临时目录>/projects`。三道门**全部**满足才预置：
//!
//! 1. debug 构建：整个模块只编进 debug 构建（`storage/mod.rs` 按 `cfg(debug_assertions)` 声明，
//!    唯一调用点 `commands/workspace.rs` 同样只在 debug 编译），正式包里没有这段代码；
//! 2. 编译期构建渠道不是 release；
//! 3. e2e 数据目录覆盖确实生效（[`DataRoot::e2e_base`] 有值，其本身已按
//!    [`super::data_root::OverrideGate`] 判过 debug 与渠道）。
//!
//! 写入走 [`set_projects_home`]，宿主原有校验（绝对路径、本机、非符号链接、空目录、不在数据根 /
//! 账号目录 / 安装目录内、非系统目录、非用户主目录祖先）一条不少。已配置过就不再动。
//!
//! [`DataRoot::e2e_base`]: super::data_root::DataRoot::e2e_base

use super::data_root::CHANNEL_RELEASE;
use super::projects_home::{projects_home_state, set_projects_home};
use std::path::{Path, PathBuf};

/// e2e 临时目录下预置的全局工作目录名（与 `E2E_HOME_DIR`、数据根同级）。
pub const E2E_PROJECTS_DIR: &str = "projects";

/// 按构建条件与覆盖结果算出要预置的目录；任一道门不满足返回 `None`。
pub fn preset_target(
    debug_build: bool,
    build_channel: Option<&str>,
    e2e_base: Option<&Path>,
) -> Option<PathBuf> {
    if !debug_build {
        return None;
    }
    if build_channel.map(str::trim) == Some(CHANNEL_RELEASE) {
        return None;
    }
    e2e_base.map(|base| base.join(E2E_PROJECTS_DIR))
}

/// e2e 覆盖生效且账号尚未配置全局工作目录时预置；返回是否写入了新值。
/// 本函数随模块只存在于 debug 构建。
pub fn preset_if_e2e(
    user_root: &Path,
    config_dir: &Path,
    install_dir: &Path,
) -> Result<bool, String> {
    let root = super::data_root::current();
    let target = preset_target(
        cfg!(debug_assertions),
        super::data_root::BUILD_CHANNEL,
        root.e2e_base.as_deref(),
    );
    match target {
        Some(target) => apply_preset(user_root, config_dir, install_dir, &target),
        None => Ok(false),
    }
}

/// 已配置就不动；否则建空目录并按正式校验写入。
fn apply_preset(
    user_root: &Path,
    config_dir: &Path,
    install_dir: &Path,
    target: &Path,
) -> Result<bool, String> {
    if projects_home_state(user_root)?.configured {
        return Ok(false);
    }
    std::fs::create_dir_all(target).map_err(|e| format!("create e2e projects home: {e}"))?;
    set_projects_home(user_root, config_dir, install_dir, target.to_path_buf())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn preset_target_requires_debug_non_release_and_override() {
        let base = Path::new("/tmp/e2e-base");
        let expected = Some(base.join(E2E_PROJECTS_DIR));
        assert_eq!(preset_target(false, None, Some(base)), None, "release 构建");
        assert_eq!(preset_target(true, Some(CHANNEL_RELEASE), Some(base)), None);
        assert_eq!(preset_target(true, Some(" release "), Some(base)), None);
        assert_eq!(preset_target(true, None, None), None, "覆盖未生效");
        assert_eq!(preset_target(true, None, Some(base)), expected);
        assert_eq!(preset_target(true, Some("dev"), Some(base)), expected);
    }

    #[test]
    fn preset_if_e2e_is_noop_without_override() {
        assert!(super::super::data_root::current().e2e_base.is_none());
        let root = tempdir().unwrap();
        let user_root = root.path().join("private").join("user");
        std::fs::create_dir_all(&user_root).unwrap();
        let config = root.path().join("private");
        assert!(!preset_if_e2e(&user_root, &config, &config).unwrap());
        assert!(!projects_home_state(&user_root).unwrap().configured);
    }

    #[test]
    fn apply_preset_writes_once_and_keeps_existing_choice() {
        let base = tempdir().unwrap();
        let config = base.path().join("StablEdge");
        let user_root = config.join("user");
        std::fs::create_dir_all(&user_root).unwrap();
        let target = base.path().join(E2E_PROJECTS_DIR);

        assert!(apply_preset(&user_root, &config, &config, &target).unwrap());
        let state = projects_home_state(&user_root).unwrap();
        assert!(state.configured);
        assert_eq!(state.path.unwrap(), target.canonicalize().unwrap());

        let other = base.path().join("other");
        assert!(!apply_preset(&user_root, &config, &config, &other).unwrap());
        assert!(!other.exists(), "已配置时不建目录、不改值");
    }

    #[test]
    fn apply_preset_keeps_host_validation() {
        let base = tempdir().unwrap();
        let config = base.path().join("StablEdge");
        let user_root = config.join("user");
        std::fs::create_dir_all(&user_root).unwrap();

        let inside_data_root = config.join(E2E_PROJECTS_DIR);
        assert_eq!(
            apply_preset(&user_root, &config, &config, &inside_data_root).unwrap_err(),
            "GLOBAL_HOME_PRIVATE_PATH_DENIED"
        );

        let non_empty = base.path().join(E2E_PROJECTS_DIR);
        std::fs::create_dir_all(&non_empty).unwrap();
        std::fs::write(non_empty.join("leftover.txt"), b"x").unwrap();
        assert_eq!(
            apply_preset(&user_root, &config, &config, &non_empty).unwrap_err(),
            "GLOBAL_HOME_NOT_EMPTY"
        );
        assert!(!projects_home_state(&user_root).unwrap().configured);
    }
}
