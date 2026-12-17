//! 虚拟文件粘贴的上限与 `FILEGROUPDESCRIPTORW` 二进制布局。
//!
//! Linux 图形版只用单文件上限（粘贴的图片），其余是 Windows 描述解析用的，在那里按死代码放行。
#![cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]

/// 一次粘贴最多收几个文件；多出的记为 `TooMany`。
pub(super) const VIRTUAL_PASTE_MAX_FILES: usize = 20;
/// 单个文件的字节上限（50 MiB）：内容要整块读进内存再落盘。
pub(super) const VIRTUAL_PASTE_MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;
/// 一次粘贴累计的字节上限（200 MiB）。
pub(super) const VIRTUAL_PASTE_MAX_TOTAL_BYTES: u64 = 200 * 1024 * 1024;
/// 描述（`FileGroupDescriptorW`）本身的字节上限：约 7000 项，远超正常复制。
#[cfg(target_os = "windows")]
pub(super) const DESCRIPTOR_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// `FILEGROUPDESCRIPTORW` 头部 `cItems`（u32）的字节数。
pub(super) const DESCRIPTOR_COUNT_BYTES: usize = 4;
/// 单个 `FILEDESCRIPTORW` 的字节数：72 字节定长字段 + `cFileName[260]`（UTF-16）。
pub(super) const FILE_DESCRIPTOR_BYTES: usize = 592;
/// `FILEDESCRIPTORW` 内各字段偏移。
pub(super) const FD_FLAGS_OFFSET: usize = 0;
pub(super) const FD_ATTRIBUTES_OFFSET: usize = 36;
pub(super) const FD_SIZE_HIGH_OFFSET: usize = 64;
pub(super) const FD_SIZE_LOW_OFFSET: usize = 68;
pub(super) const FD_NAME_OFFSET: usize = 72;
/// `cFileName` 的 UTF-16 码元数（MAX_PATH）。
pub(super) const FD_NAME_UNITS: usize = 260;
/// `dwFlags`：`FD_ATTRIBUTES` / `FD_FILESIZE` 位。
pub(super) const FD_ATTRIBUTES_FLAG: u32 = 0x0000_0004;
pub(super) const FD_FILESIZE_FLAG: u32 = 0x0000_0040;
/// `dwFileAttributes`：`FILE_ATTRIBUTE_DIRECTORY`。
pub(super) const FILE_ATTRIBUTE_DIRECTORY_BIT: u32 = 0x0000_0010;
