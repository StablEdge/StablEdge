//! 系统剪贴板里的「虚拟文件」（0010）。
//!
//! 资源管理器复制文件放的是 CF_HDROP（真实路径，见
//! `commands::file_manager::fs_local_ops::read_clipboard_file_paths`）；微信、Outlook 等应用复制
//! 文件时只放 `FileGroupDescriptorW`（文件名 / 大小）+ `FileContents`（按索引取内容），没有路径。
//! 这里按描述逐个读出内容，交给调用方存成附件。
//!
//! - [`types`]：跨平台的结果形状与跳过原因；
//! - `virtual_files`：描述解析、文件名净化、上限规划（纯函数，单测覆盖）；
//! - `virtual_files_win`：Windows 上经 OLE `IDataObject` 读取；
//! - `linux`：Linux 图形版经 GTK 主线程读文件管理器复制的文件列表和图片（`image/png`），
//!   URI 列表的解析在 `uri_list`（纯函数，单测覆盖）。Linux 上没有虚拟文件这种格式，图片走
//!   虚拟文件这条路存成附件：WebKitGTK 的粘贴事件里常常拿不到位图。
//!
//! Mac 不做（归入 Mac 清单），纯终端宿主没有剪贴板：恒返回「没有文件 / 没有虚拟文件」。

#[cfg(any(target_os = "windows", test, all(feature = "gui", target_os = "linux")))]
mod constants;
#[cfg(all(feature = "gui", target_os = "linux"))]
mod linux;
mod types;
#[cfg(all(target_os = "linux", any(feature = "gui", test)))]
mod uri_list;
#[cfg(any(target_os = "windows", test))]
mod virtual_files;
#[cfg(target_os = "windows")]
mod virtual_files_win;

pub(crate) use types::{VirtualPasteSkipReason, VirtualRead};

/// 读取剪贴板里的虚拟文件，每读出一个就交给 `sink`（参数：净化后的文件名、内容）。
///
/// `sink` 返回 `Err` 时该文件记为 [`VirtualPasteSkipReason::Unreadable`]，其余照常。
/// 剪贴板里没有 `FileGroupDescriptorW` 时返回 `found == false`。
#[cfg(target_os = "windows")]
pub(crate) fn read_virtual_files<T, F>(sink: F) -> std::io::Result<VirtualRead<T>>
where
    T: Send + 'static,
    F: FnMut(&str, Vec<u8>) -> Result<T, ()> + Send + 'static,
{
    virtual_files_win::read_virtual_files(sink)
}

/// Linux 图形版：剪贴板里的图片（截图、浏览器复制的图片）按一个附件交给 `sink`；
/// 没有图片时 `found == false`。
#[cfg(all(feature = "gui", target_os = "linux"))]
pub(crate) fn read_virtual_files<T, F>(sink: F) -> std::io::Result<VirtualRead<T>>
where
    T: Send + 'static,
    F: FnMut(&str, Vec<u8>) -> Result<T, ()> + Send + 'static,
{
    linux::read_image(sink)
}

/// Mac、纯终端宿主：剪贴板没有这类格式可读，恒返回「没有虚拟文件」。
#[cfg(not(any(target_os = "windows", all(feature = "gui", target_os = "linux"))))]
pub(crate) fn read_virtual_files<T, F>(_sink: F) -> std::io::Result<VirtualRead<T>>
where
    T: Send + 'static,
    F: FnMut(&str, Vec<u8>) -> Result<T, ()> + Send + 'static,
{
    Ok(VirtualRead::absent())
}

/// 剪贴板里复制的文件 / 文件夹路径（Windows 的 CF_HDROP 读取在 `fs_local_ops`）。
/// Linux 图形版读文件管理器放的 URI 列表；剪贴板里不是文件列表时返回空 Vec。
#[cfg(all(feature = "gui", target_os = "linux"))]
pub(crate) fn read_file_paths() -> std::io::Result<Vec<std::path::PathBuf>> {
    linux::read_file_paths()
}

/// Mac、纯终端宿主：恒为空。
#[cfg(not(any(target_os = "windows", all(feature = "gui", target_os = "linux"))))]
pub(crate) fn read_file_paths() -> std::io::Result<Vec<std::path::PathBuf>> {
    Ok(Vec::new())
}
