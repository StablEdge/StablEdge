use crate::security::error::SecurityError;
use std::path::{Path, PathBuf};

/// 为一次 `plugin_pack` 请求解析用户选定的任意源码/输出位置。
///
/// 该能力只属于打包路由，不写入 `FileSecurityGuard` 的会话 allowlist，因此不会
/// 顺带扩大 shell、文件工具等其它能力。插件打包工具本身仍走 Agent 高风险确认。
pub fn authorize_once(
    source: &Path,
    output: &Path,
    user_root: &Path,
    resource_dir: &Path,
) -> Result<(PathBuf, PathBuf), SecurityError> {
    let source = source
        .canonicalize()
        .map_err(|_| SecurityError::PathNotFound(source.display().to_string()))?;
    if !source.is_dir() {
        return Err(SecurityError::Validation(
            "plugin source must be a directory".to_owned(),
        ));
    }
    let output_parent = output.parent().ok_or_else(|| {
        SecurityError::Validation("plugin output must have a parent directory".to_owned())
    })?;
    let output_parent = output_parent
        .canonicalize()
        .map_err(|_| SecurityError::PathNotFound(output_parent.display().to_string()))?;
    let output_name = output
        .file_name()
        .ok_or_else(|| SecurityError::Validation("plugin output must be a file path".to_owned()))?;
    let output = output_parent.join(output_name);
    for protected in protected_roots(user_root, resource_dir) {
        if source.starts_with(&protected) || output.starts_with(&protected) {
            return Err(SecurityError::Validation(
                "plugin pack path is inside a protected application or system directory".to_owned(),
            ));
        }
    }
    Ok((source, output))
}

/// 为一次「打开产物预览」请求（如主题 `open_preview`）解析一个已存在的文件。
///
/// 与 [`authorize_once`] 同一套受保护目录：应用数据、随包资源、安装目录和系统目录一律拒，
/// 同样不写入会话 allowlist。
pub fn authorize_existing_file(
    path: &Path,
    user_root: &Path,
    resource_dir: &Path,
) -> Result<PathBuf, SecurityError> {
    let path = path
        .canonicalize()
        .map_err(|_| SecurityError::PathNotFound(path.display().to_string()))?;
    if !path.is_file() {
        return Err(SecurityError::Validation(
            "preview target must be a file".to_owned(),
        ));
    }
    if protected_roots(user_root, resource_dir)
        .iter()
        .any(|protected| path.starts_with(protected))
    {
        return Err(SecurityError::Validation(
            "preview path is inside a protected application or system directory".to_owned(),
        ));
    }
    Ok(path)
}

fn protected_roots(user_root: &Path, resource_dir: &Path) -> Vec<PathBuf> {
    let mut roots = vec![user_root.to_path_buf(), resource_dir.to_path_buf()];
    if let Ok(executable) = std::env::current_exe() {
        if let Some(parent) = executable.parent() {
            roots.push(parent.to_path_buf());
        }
    }
    for variable in ["WINDIR", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(path) = std::env::var_os(variable) {
            roots.push(PathBuf::from(path));
        }
    }
    roots
        .into_iter()
        .map(|root| root.canonicalize().unwrap_or(root))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arbitrary_user_directory_is_allowed_but_app_data_is_not() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        let output_dir = root.path().join("dist");
        let user_root = root.path().join("app-data");
        let resources = root.path().join("resources");
        for path in [&source, &output_dir, &user_root, &resources] {
            std::fs::create_dir_all(path).unwrap();
        }
        assert!(authorize_once(
            &source,
            &output_dir.join("demo.seplugin"),
            &user_root,
            &resources
        )
        .is_ok());
        assert!(authorize_once(
            &user_root,
            &output_dir.join("demo.seplugin"),
            &user_root,
            &resources
        )
        .is_err());
    }

    #[test]
    fn preview_file_must_exist_outside_protected_roots() {
        let root = tempfile::tempdir().unwrap();
        let user_root = root.path().join("app-data");
        let resources = root.path().join("resources");
        let work = root.path().join("work");
        for path in [&user_root, &resources, &work] {
            std::fs::create_dir_all(path).unwrap();
        }
        let ok = work.join("demo.sdt");
        let inside = user_root.join("demo.sdt");
        std::fs::write(&ok, b"x").unwrap();
        std::fs::write(&inside, b"x").unwrap();
        assert!(authorize_existing_file(&ok, &user_root, &resources).is_ok());
        assert!(authorize_existing_file(&inside, &user_root, &resources).is_err());
        assert!(authorize_existing_file(&work, &user_root, &resources).is_err());
        assert!(
            authorize_existing_file(&work.join("missing.sdt"), &user_root, &resources).is_err()
        );
    }
}
