//! `<user_root>/themes/active.json`：当前主题、退回历史（最多 5 个）、修订号与布局备份
//! （方案 2.8、4.1、4.5）。读改写在进程内的一把锁下完成，文件原子替换。
//!
//! 布局备份规则：应用带布局的主题时，备份只在「还没有备份」时写入，始终是用主题之前的那份；
//! 退回 / 重置时把备份带出给前端恢复，然后清掉。备份对宿主是不透明 JSON，只查大小和形状。

#[cfg(feature = "gui")]
use super::constants::MAX_HISTORY;
use super::constants::{ACTIVE_FILE, ACTIVE_SCHEMA_VERSION};
#[cfg(feature = "gui")]
use super::error::ThemeError;
use super::error::ThemeResult;
#[cfg(feature = "gui")]
use super::layout::validate_layout_backup;
use super::report::ThemeActiveState;
use super::store::read_json;
#[cfg(feature = "gui")]
use super::store::{read_manifest, theme_dir, write_json};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActiveFile {
    schema_version: u32,
    active: Option<String>,
    #[serde(default)]
    history: Vec<String>,
    #[serde(default)]
    revision: u64,
    #[serde(default)]
    layout_applied: bool,
    #[serde(default)]
    layout_backup: Option<Value>,
    #[serde(default)]
    layout_revision_at_apply: Option<u64>,
}

impl ActiveFile {
    fn view(&self, layout_backup: Option<Value>) -> ThemeActiveState {
        ThemeActiveState {
            theme_id: self.active.clone(),
            history: self.history.clone(),
            revision: self.revision,
            layout_applied: self.layout_applied,
            layout_revision_at_apply: self.layout_revision_at_apply,
            layout_backup,
        }
    }

    /// 退回 / 重置共用：布局备份带出并清掉。
    #[cfg(feature = "gui")]
    fn take_layout(&mut self) -> Option<Value> {
        self.layout_applied = false;
        self.layout_revision_at_apply = None;
        self.layout_backup.take()
    }
}

/// `ui_theme_apply` 的布局部分。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Default)]
pub struct ApplyLayout {
    pub apply_layout: bool,
    pub layout_backup: Option<Value>,
    pub layout_revision: Option<u64>,
}

fn lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn load(themes_root: &Path) -> ThemeResult<ActiveFile> {
    Ok(
        read_json::<ActiveFile>(&themes_root.join(ACTIVE_FILE))?.unwrap_or(ActiveFile {
            schema_version: ACTIVE_SCHEMA_VERSION,
            ..ActiveFile::default()
        }),
    )
}

#[cfg(feature = "gui")]
fn save(themes_root: &Path, file: &mut ActiveFile) -> ThemeResult<()> {
    file.schema_version = ACTIVE_SCHEMA_VERSION;
    file.revision = file.revision.saturating_add(1);
    std::fs::create_dir_all(themes_root)
        .map_err(|error| ThemeError::io("创建主题目录失败", error))?;
    write_json(&themes_root.join(ACTIVE_FILE), file)
}

/// 当前状态（不带布局备份）。
pub fn read(themes_root: &Path) -> ThemeResult<ThemeActiveState> {
    let _guard = lock();
    Ok(load(themes_root)?.view(None))
}

#[cfg(feature = "gui")]
pub fn active_id(themes_root: &Path) -> ThemeResult<Option<String>> {
    Ok(read(themes_root)?.theme_id)
}

#[cfg(feature = "gui")]
fn push_history(history: &mut Vec<String>, theme_id: &str) {
    history.retain(|known| known != theme_id);
    history.insert(0, theme_id.to_string());
    history.truncate(MAX_HISTORY);
}

#[cfg(feature = "gui")]
pub fn apply(
    themes_root: &Path,
    theme_id: &str,
    layout: ApplyLayout,
) -> ThemeResult<ThemeActiveState> {
    let dir = theme_dir(themes_root, theme_id)?;
    let has_layout = read_manifest(&dir)?.has_workspace_layout();
    if let Some(backup) = &layout.layout_backup {
        validate_layout_backup(backup)?;
    }
    let _guard = lock();
    let mut file = load(themes_root)?;
    if let Some(previous) = file.active.clone().filter(|previous| previous != theme_id) {
        push_history(&mut file.history, &previous);
    }
    file.history.retain(|known| known != theme_id);
    if layout.apply_layout && has_layout {
        if file.layout_backup.is_none() {
            file.layout_backup = layout.layout_backup;
        }
        file.layout_applied = true;
        file.layout_revision_at_apply = layout.layout_revision;
    }
    file.active = Some(theme_id.to_string());
    save(themes_root, &mut file)?;
    Ok(file.view(None))
}

/// 退回 `history` 里上一个还存在的主题；没有就回官方主题。
#[cfg(feature = "gui")]
pub fn revert(themes_root: &Path) -> ThemeResult<ThemeActiveState> {
    let _guard = lock();
    let mut file = load(themes_root)?;
    let mut next = None;
    while !file.history.is_empty() {
        let candidate = file.history.remove(0);
        if theme_dir(themes_root, &candidate).is_ok() {
            next = Some(candidate);
            break;
        }
    }
    file.active = next;
    let backup = file.take_layout();
    save(themes_root, &mut file)?;
    Ok(file.view(backup))
}

/// 直接回官方明暗（`active = null`）；历史保留，设置页仍能再选回去。
#[cfg(feature = "gui")]
pub fn reset(themes_root: &Path) -> ThemeResult<ThemeActiveState> {
    let _guard = lock();
    let mut file = load(themes_root)?;
    if let Some(previous) = file.active.take() {
        push_history(&mut file.history, &previous);
    }
    let backup = file.take_layout();
    save(themes_root, &mut file)?;
    Ok(file.view(backup))
}

/// 删除主题后从历史里去掉它；调用方保证它已不是当前主题（先 reset 再删）。
#[cfg(feature = "gui")]
pub fn forget(themes_root: &Path, theme_id: &str) -> ThemeResult<()> {
    let _guard = lock();
    let mut file = load(themes_root)?;
    let before = file.history.len();
    file.history.retain(|known| known != theme_id);
    if file.history.len() != before {
        save(themes_root, &mut file)?;
    }
    Ok(())
}
