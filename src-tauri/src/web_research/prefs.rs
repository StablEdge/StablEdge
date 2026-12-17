//! 偏好：联网调研总开关 + 搜索引擎（默认开），落盘于 user_root。

use super::constants::{
    ENGINE_BAIDU_HTML, ENGINE_GOOGLE_HTML, PREFS_FILE_NAME, PREFS_SCHEMA_VERSION, SUPPORTED_ENGINES,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WebResearchPrefs {
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    /// `baidu_html` | `google_html`
    #[serde(default = "default_engine")]
    pub engine: String,
    // 旧版的 `custom_search_url_template`（custom 引擎）0.4.6 删了：没有 deny_unknown_fields，
    // 旧文件里的值读入时忽略；老版本这个字段带 default，读新文件也不报错。
    /// 缺省为 0，代表这份偏好来自还没有版本号的旧格式。
    #[serde(default)]
    pub schema_version: u32,
}

fn default_enabled() -> bool {
    true
}

fn default_engine() -> String {
    ENGINE_BAIDU_HTML.to_string()
}

impl Default for WebResearchPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            engine: default_engine(),
            schema_version: PREFS_SCHEMA_VERSION,
        }
    }
}

fn prefs_path(user_root: &Path) -> std::path::PathBuf {
    user_root.join(PREFS_FILE_NAME)
}

pub fn load_prefs(user_root: &Path) -> WebResearchPrefs {
    let path = prefs_path(user_root);
    let Ok(raw) = fs::read_to_string(path) else {
        return WebResearchPrefs::default();
    };
    let prefs = serde_json::from_str::<WebResearchPrefs>(&raw).unwrap_or_default();
    migrate_supported_engine(prefs)
}

/// v3 的可选面只保留 Baidu / Google；旧引擎统一迁移到 Baidu。
fn migrate_supported_engine(mut prefs: WebResearchPrefs) -> WebResearchPrefs {
    if !matches!(
        prefs.engine.as_str(),
        ENGINE_BAIDU_HTML | ENGINE_GOOGLE_HTML
    ) {
        prefs.engine = default_engine();
    }
    prefs.schema_version = PREFS_SCHEMA_VERSION;
    prefs
}

pub fn validate_prefs(prefs: &WebResearchPrefs) -> Result<(), String> {
    if !SUPPORTED_ENGINES.contains(&prefs.engine.as_str()) {
        return Err(format!("不支持的搜索引擎: {}", prefs.engine));
    }
    Ok(())
}

pub fn save_prefs(user_root: &Path, prefs: &WebResearchPrefs) -> Result<(), String> {
    validate_prefs(prefs)?;
    let path = prefs_path(user_root);
    let raw = serde_json::to_string_pretty(prefs).map_err(|err| err.to_string())?;
    fs::write(path, raw).map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn load_from(dir: &Path, raw: &str) -> WebResearchPrefs {
        fs::write(dir.join(PREFS_FILE_NAME), raw).expect("write prefs");
        load_prefs(dir)
    }

    #[test]
    fn rejects_removed_engine() {
        let prefs = WebResearchPrefs {
            engine: "bing_html".into(),
            ..WebResearchPrefs::default()
        };
        assert!(validate_prefs(&prefs).is_err());
    }

    #[test]
    fn accepts_google() {
        let prefs = WebResearchPrefs {
            engine: ENGINE_GOOGLE_HTML.into(),
            ..WebResearchPrefs::default()
        };
        assert!(validate_prefs(&prefs).is_ok());
    }

    #[test]
    fn defaults_to_and_accepts_baidu() {
        assert!(validate_prefs(&WebResearchPrefs::default()).is_ok());
        assert_eq!(WebResearchPrefs::default().engine, ENGINE_BAIDU_HTML);
    }

    #[test]
    fn an_old_duckduckgo_file_is_migrated_to_baidu() {
        let dir = tempfile::tempdir().expect("tempdir");
        let prefs = load_from(
            dir.path(),
            r#"{"enabled":true,"engine":"duckduckgo_html","custom_search_url_template":""}"#,
        );
        assert_eq!(prefs.engine, ENGINE_BAIDU_HTML);
    }

    #[test]
    fn a_google_choice_survives_reload() {
        let dir = tempfile::tempdir().expect("tempdir");
        let chosen = WebResearchPrefs {
            engine: ENGINE_GOOGLE_HTML.to_string(),
            ..WebResearchPrefs::default()
        };
        save_prefs(dir.path(), &chosen).expect("save");
        assert_eq!(load_prefs(dir.path()).engine, ENGINE_GOOGLE_HTML);
    }

    #[test]
    fn an_old_custom_instance_is_migrated_to_baidu() {
        let dir = tempfile::tempdir().expect("tempdir");
        let prefs = load_from(
            dir.path(),
            r#"{"enabled":true,"engine":"custom","custom_search_url_template":"https://searx.example/search?q={query}"}"#,
        );
        assert_eq!(prefs.engine, ENGINE_BAIDU_HTML);
        // 旧字段只是被忽略，重存后不再出现。
        save_prefs(dir.path(), &prefs).expect("save");
        let raw = fs::read_to_string(dir.path().join(PREFS_FILE_NAME)).expect("read");
        assert!(!raw.contains("custom_search_url_template"));
    }
}
