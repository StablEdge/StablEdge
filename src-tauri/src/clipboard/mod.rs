//! 系统剪贴板里的「虚拟文件」（0010）。
//!
//! 资源管理器复制文件放的是 CF_HDROP（真实路径，见
//! `commands::file_manager::fs_local_ops::read_clipboard_file_paths`）；微信、Outlook 等应用复制
//! 文件时只放 `FileGroupDescriptorW`（文件名 / 大小）+ `FileContents`（按索引取内容），没有路径。
//! 这里按描述逐个读出内容，交给调用方存成附件。
//!
//! - [`types`]：跨平台的结果形状与跳过原因；
//! - `virtual_files`：描述解析、文件名净化、上限规划（纯函数，单测覆盖）；
//! - `virtual_files_win`：Windows 上经 OLE `IDataObject` 读取。
//!
//! Mac 不做（归入 Mac 清单）：非 Windows 平台恒返回「剪贴板里没有虚拟文件」，行为与之前一致。

#[cfg(any(target_os = "windows", test))]
mod constants;
mod types;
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

/// 非 Windows：剪贴板没有这类格式可读，恒返回「没有虚拟文件」。
#[cfg(not(target_os = "windows"))]
pub(crate) fn read_virtual_files<T, F>(_sink: F) -> std::io::Result<VirtualRead<T>>
where
    T: Send + 'static,
    F: FnMut(&str, Vec<u8>) -> Result<T, ()> + Send + 'static,
{
    Ok(VirtualRead::absent())
}
