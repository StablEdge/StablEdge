//! 按断开前的 DACL 映像恢复受保护目录 P 的继承（仅 Windows），供 `windows_acl_detach` 用：
//! 能走快路径就把原 DACL 原样写回，只改 P 这一层；否则删掉复制件、整树恢复继承。

use crate::security::sandbox::windows_acl_image::{
    fingerprint, is_inherited, is_protected, read_image, without_copies, AceWriter, DaclImage,
    Inheritance,
};
use crate::security::sandbox::windows_detach_journal::Entry;
use std::path::Path;

#[derive(Debug)]
pub(super) enum RestoreError {
    /// 期间有人改过 P 的 DACL（复制件缺了），不碰它。
    Modified,
    /// 读写 DACL 失败。
    Write(String),
}

/// 删掉复制件、恢复继承。P 已不在、或已不是保护态且复制件也不在了，都算已恢复。
/// 能走快路径（见 `windows_acl_detach` 模块文档）就只改 P 这一层，否则整树恢复。
pub(super) fn restore(path: &Path, entry: &Entry, writer: AceWriter) -> Result<(), RestoreError> {
    if !path.exists() {
        return Ok(());
    }
    let image = read_image(path).map_err(RestoreError::Write)?;
    let explicit: Vec<Vec<u8>> = image
        .aces
        .iter()
        .filter(|ace| !is_inherited(ace))
        .cloned()
        .collect();
    match without_copies(&explicit, &entry.copies) {
        Some(kept) => match fast_original(path, entry, &kept) {
            Some(original) => writer(
                path,
                original.revision,
                &original.aces,
                Inheritance::Exact {
                    control: original.control,
                },
            ),
            None => writer(path, image.revision, &kept, Inheritance::Inherited),
        }
        .map_err(RestoreError::Write),
        None if is_protected(&image) => Err(RestoreError::Modified),
        None => Ok(()),
    }
}

/// 快路径的前提：记录里有原 DACL 和父目录指纹、父目录指纹没变、P 去掉复制件后的显式 ACE
/// 与断开前的显式 ACE 一致（期间没人改过 P）。任一不满足就整树恢复。
fn fast_original<'a>(path: &Path, entry: &'a Entry, kept: &[Vec<u8>]) -> Option<&'a DaclImage> {
    let original = entry.original.as_ref()?;
    let recorded = entry.parent_fingerprint.as_deref()?;
    let current = parent_fingerprint(path)?;
    let original_explicit: Vec<&Vec<u8>> = original
        .aces
        .iter()
        .filter(|ace| !is_inherited(ace))
        .collect();
    let unchanged = kept.iter().eq(original_explicit);
    (current == recorded && unchanged).then_some(original)
}

/// `path` 父目录 DACL 的指纹；没有父目录或读不到时返回 `None`（只走整树恢复）。
pub(super) fn parent_fingerprint(path: &Path) -> Option<String> {
    let parent = path.parent()?;
    read_image(parent).ok().map(|image| fingerprint(&image))
}
