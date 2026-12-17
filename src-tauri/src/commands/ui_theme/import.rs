//! 导入前检查、导入（带进度与取消）。导入只发生在用户在导入确认弹窗里点了「导入」之后；
//! 双击 `.sdt`、拖放、Skill 都只会打开这个弹窗。

use super::{account_themes_root, blocking, notify_changed, to_command_error, APP_VERSION};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::ipc::constants::events::UI_THEME_IMPORT_PROGRESS;
use crate::state::{AccountScopeToken, AppState};
use crate::theme::constants::THEME_PACKAGE_EXTENSION;
use crate::theme::import::{import_package, ImportRequest};
use crate::theme::inspect::inspect_package;
use crate::theme::report::{
    ThemeImportProgress, ThemeImportStage, ThemeInspectReport, ThemeSource, ThemeSummary,
};
use crate::theme::{active, store};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter, State};

/// 一个请求 id 的长度上限；前端用 uuid。
const MAX_REQUEST_ID_CHARS: usize = 64;

/// 进行中的导入：请求 id → 取消标志。
fn running() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static RUNNING: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 登记一次导入；离开作用域时注销。
struct Registration(String);

impl Registration {
    fn new(request_id: &str) -> CommandResult<(Self, Arc<AtomicBool>)> {
        let valid = !request_id.is_empty()
            && request_id.len() <= MAX_REQUEST_ID_CHARS
            && request_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        if !valid {
            return Err(SerializableError::validation("requestId 不合法"));
        }
        let flag = Arc::new(AtomicBool::new(false));
        let mut map = running()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if map.contains_key(request_id) {
            return Err(SerializableError::validation(
                "同一个 requestId 的导入已在进行",
            ));
        }
        map.insert(request_id.to_string(), Arc::clone(&flag));
        Ok((Self(request_id.to_string()), flag))
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        let mut map = running()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.remove(&self.0);
    }
}

fn checked_package_path(package_path: &str) -> CommandResult<PathBuf> {
    let path = PathBuf::from(package_path);
    let is_sdt = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(THEME_PACKAGE_EXTENSION));
    if !path.is_absolute() || !is_sdt {
        return Err(SerializableError::validation(
            "主题包路径必须是 .sdt 文件的绝对路径",
        ));
    }
    Ok(path)
}

/// 导入前检查：不落盘，返回摘要、预览图、丢弃项、对比度和错误列表。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_inspect(
    state: State<'_, AppState>,
    package_path: String,
) -> CommandResult<ThemeInspectReport> {
    let package = checked_package_path(&package_path)?;
    let root = account_themes_root(&state);
    blocking(move || inspect_package(&package, &root, APP_VERSION)).await
}

/// 导入一个主题包。`replaceThemeId` 给了就是「更新已有主题」（只认同作者同 id）。
/// 进度经 `ui_theme_import_progress` 只发给发起导入的窗口，每 100 ms 最多一条。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_import(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    package_path: String,
    request_id: String,
    replace_theme_id: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThemeSummary> {
    let _guard = account_write_guard(&state, &scope_token, "ui_theme_import").await?;
    let package = checked_package_path(&package_path)?;
    let (_registration, cancel) = Registration::new(&request_id)?;
    let user_root = state.user_root();
    let root = account_themes_root(&state);
    let label = window.label().to_string();
    let emitter = app.clone();
    let replace = replace_theme_id.clone();
    let task_root = root.clone();
    let theme_id = blocking(move || {
        let mut progress = |stage: ThemeImportStage, done: u64, total: u64, entry: Option<&str>| {
            let payload = ThemeImportProgress {
                request_id: request_id.clone(),
                stage,
                done_bytes: done,
                total_bytes: total,
                current_entry: entry.map(str::to_string),
            };
            if let Err(error) = emitter.emit_to(label.as_str(), UI_THEME_IMPORT_PROGRESS, payload) {
                tracing::debug!(%error, "emit theme import progress failed");
            }
        };
        import_package(ImportRequest {
            package: &package,
            themes_root: &task_root,
            app_version: APP_VERSION,
            source: ThemeSource::Imported,
            replace_theme_id: replace.as_deref(),
            cancel: cancel.as_ref(),
            progress: &mut progress,
        })
    })
    .await?;
    let active_state = active::read(&root).map_err(to_command_error)?;
    if replace_theme_id.is_some() && active_state.theme_id.as_deref() == Some(theme_id.as_str()) {
        notify_changed(
            &app,
            &user_root,
            active_state.theme_id.clone(),
            active_state.revision,
        );
    }
    store::summary(&root, &theme_id, active_state.theme_id.as_deref()).map_err(to_command_error)
}

/// 取消进行中的导入；请求已结束或不存在时什么也不做。暂存目录由导入自己删。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_import_cancel(request_id: String) -> CommandResult<()> {
    let map = running()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(flag) = map.get(&request_id) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_ids_are_validated_and_released() {
        assert!(Registration::new("").is_err());
        assert!(Registration::new("../x").is_err());
        assert!(Registration::new(&"a".repeat(MAX_REQUEST_ID_CHARS + 1)).is_err());
        let (registration, flag) = Registration::new("req-1").unwrap();
        assert!(Registration::new("req-1").is_err());
        running()
            .lock()
            .unwrap()
            .get("req-1")
            .unwrap()
            .store(true, Ordering::SeqCst);
        assert!(flag.load(Ordering::SeqCst));
        drop(registration);
        assert!(Registration::new("req-1").is_ok());
    }

    #[test]
    fn package_path_must_be_absolute() {
        assert!(checked_package_path("relative.sdt").is_err());
        let absolute = std::env::temp_dir().join("theme.SDT");
        assert!(checked_package_path(absolute.to_str().unwrap()).is_ok());
        let zip = std::env::temp_dir().join("theme.zip");
        assert!(checked_package_path(zip.to_str().unwrap()).is_err());
    }
}
