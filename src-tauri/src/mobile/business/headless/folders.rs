//! 投影里的侧栏分组（纯终端宿主）：从 user.db 读（[`crate::folders_core`]，与图形版侧栏、终端桥同一
//! 份），图标、颜色再按键表归一一次（不认识的按默认，同图形版 `sidebarFolderAppearance`）；订阅
//! `folders_changed`，任一入口改了分组下一拍就重读并推 `projects.changed`。
use std::collections::HashMap;

use super::super::view::types::MobileFolder;
use crate::folders_core::constants::FOLDERS_CHANGED;
use crate::folders_core::normalize::{color_or_default, icon_or_default};
use crate::folders_core::{self as folders, FolderSnapshot, SidebarFolder};
use crate::host::events::HostRecvError;

/// 对话 id → 所在分组 id。
pub(super) type ThreadFolders = HashMap<String, String>;

/// 各项目的分组（已按显示顺序：置顶在前、再按用户排序）与对话归属。
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct FolderIndex {
    pub(super) by_project: HashMap<String, Vec<MobileFolder>>,
    pub(super) by_thread: ThreadFolders,
}

fn mobile_folder(folder: SidebarFolder) -> MobileFolder {
    MobileFolder {
        icon: icon_or_default(Some(&folder.icon)).to_owned(),
        color: color_or_default(Some(&folder.color)).to_owned(),
        id: folder.id,
        name: folder.name,
        pinned: folder.pinned,
    }
}

pub(super) fn index_of(snapshots: Vec<FolderSnapshot>) -> FolderIndex {
    let mut index = FolderIndex::default();
    for snapshot in snapshots {
        for assignment in snapshot.assignments {
            index
                .by_thread
                .insert(assignment.thread_id, assignment.folder_id);
        }
        let list = snapshot.folders.into_iter().map(mobile_folder).collect();
        index.by_project.insert(snapshot.workspace_id, list);
    }
    index
}

/// 全部有分组的项目。
pub(super) async fn load() -> Result<FolderIndex, String> {
    let ctx = crate::host::context()?;
    let snapshots = folders::list_all(ctx)
        .await
        .map_err(|error| error.code().to_owned())?;
    Ok(index_of(snapshots))
}

/// 订阅在调用方线程上同步建好；收到（或漏收）就让项目缓存作废、马上投影一次。
pub(super) fn watch() {
    let mut subscription = crate::host::subscribe(FOLDERS_CHANGED);
    crate::runtime::spawn_background(async move {
        while let Ok(_) | Err(HostRecvError::Lagged { .. }) = subscription.recv().await {
            refresh().await;
        }
    });
}

async fn refresh() {
    let mut core = super::core().await;
    core.caches.invalidate_projects();
    core.dirty = true;
    drop(core);
    super::kick();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders_core::constants::{DEFAULT_FOLDER_COLOR, DEFAULT_FOLDER_ICON};
    use crate::folders_core::types::FolderAssignment;

    fn folder(id: &str, icon: &str, color: &str, pinned: bool) -> SidebarFolder {
        SidebarFolder {
            id: id.into(),
            workspace_id: "w1".into(),
            name: id.to_uppercase(),
            icon: icon.into(),
            color: color.into(),
            pinned,
            position: 0,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn keeps_display_order_and_normalizes_unknown_appearance() {
        let snapshot = FolderSnapshot {
            workspace_id: "w1".into(),
            folders: vec![
                folder("f2", DEFAULT_FOLDER_ICON, DEFAULT_FOLDER_COLOR, true),
                folder("f1", "no-such-icon", "no-such-color", false),
            ],
            assignments: vec![FolderAssignment {
                thread_id: "t1".into(),
                folder_id: "f1".into(),
            }],
        };
        let index = index_of(vec![snapshot]);
        let list = &index.by_project["w1"];
        assert_eq!(
            list.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(),
            ["f2", "f1"]
        );
        assert!(list[0].pinned);
        assert_eq!(list[1].icon, DEFAULT_FOLDER_ICON);
        assert_eq!(list[1].color, DEFAULT_FOLDER_COLOR);
        assert_eq!(list[1].name, "F1");
        assert_eq!(index.by_thread["t1"], "f1");
    }

    #[test]
    fn no_snapshots_means_no_folders() {
        assert_eq!(index_of(Vec::new()), FolderIndex::default());
    }
}
