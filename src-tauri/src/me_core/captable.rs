//! Me 随包的本地模型能力表（MH 对齐稿 r3 §3）：宿主只负责找到文件、把绝对路径交给 sidecar 里的 MH。
//!
//! 表的内容和 NOTICE 由 Me 维护，放在 `resources/me-captable/`，随安装包发、不进 MH 的 wheel；
//! schema 校验、加载、改动后重读都在 MH 那边。找不到文件就不设变量，MH 按「没配」跳过，不影响启动。

use std::path::{Path, PathBuf};

/// MH 读的环境变量名（MH 对齐稿 r3 §3，值必须一致）。只有 MH 读，sidecar 自己的代码不读，所以不进 codegen。
pub(crate) const PATH_ENV: &str = "ME_MODEL_CAPABILITIES_PATH";
pub(crate) const DIR_NAME: &str = "me-captable";
pub(crate) const FILE_NAME: &str = "model-capabilities.json";

/// 安装包里的 `resource_dir/me-captable/model-capabilities.json`；debug 构建找不到时退回源码树。
pub(crate) fn bundled_path() -> Option<PathBuf> {
    let installed = crate::runtime_path::registered_resource_dir().and_then(|dir| existing(dir));
    #[cfg(debug_assertions)]
    let installed =
        installed.or_else(|| existing(&Path::new(env!("CARGO_MANIFEST_DIR")).join("resources")));
    installed
}

fn existing(resource_dir: &Path) -> Option<PathBuf> {
    let file = resource_dir.join(DIR_NAME).join(FILE_NAME);
    file.is_file().then_some(file)
}

/// spawn sidecar 时追加的环境变量；文件不在时返回空并记一条 warn。
pub(crate) fn sidecar_env() -> Vec<(String, std::ffi::OsString)> {
    match bundled_path() {
        Some(path) => vec![(PATH_ENV.to_owned(), path.into_os_string())],
        None => {
            tracing::warn!("[me-core] {DIR_NAME}/{FILE_NAME} not found; MH runs without local capability table");
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_finds_file_under_resource_dir() {
        let tmp = tempfile::tempdir().expect("tempdir");
        assert_eq!(existing(tmp.path()), None);
        let dir = tmp.path().join(DIR_NAME);
        std::fs::create_dir_all(&dir).expect("mkdir");
        std::fs::write(dir.join(FILE_NAME), "{}").expect("write");
        assert_eq!(existing(tmp.path()), Some(dir.join(FILE_NAME)));
    }

    #[test]
    fn source_tree_ships_a_valid_table() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join(DIR_NAME)
            .join(FILE_NAME);
        let text = std::fs::read_to_string(&file).expect("table in source tree");
        let value: serde_json::Value = serde_json::from_str(&text).expect("valid json");
        assert_eq!(value["version"], 1);
        assert!(value["rules"].is_array());
        assert!(
            file.with_file_name("NOTICE").is_file(),
            "NOTICE ships next to the table"
        );
    }
}
