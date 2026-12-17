//! 虚拟文件的纯逻辑：解析 `FILEGROUPDESCRIPTORW`、净化文件名、按上限规划要读哪些、限长读取。
//! 不碰剪贴板，单测直接喂字节。

use super::constants::{
    DESCRIPTOR_COUNT_BYTES, FD_ATTRIBUTES_FLAG, FD_ATTRIBUTES_OFFSET, FD_FILESIZE_FLAG,
    FD_FLAGS_OFFSET, FD_NAME_OFFSET, FD_NAME_UNITS, FD_SIZE_HIGH_OFFSET, FD_SIZE_LOW_OFFSET,
    FILE_ATTRIBUTE_DIRECTORY_BIT, FILE_DESCRIPTOR_BYTES, VIRTUAL_PASTE_MAX_FILES,
    VIRTUAL_PASTE_MAX_FILE_BYTES, VIRTUAL_PASTE_MAX_TOTAL_BYTES,
};
use super::types::VirtualPasteSkipReason;
use std::io::Read;

/// 描述里的一项（`FILEDESCRIPTORW`）。`index` 即读 `FileContents` 时的 `lindex`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct DescriptorEntry {
    pub index: usize,
    pub raw_name: String,
    /// 只有 `dwFlags` 带 `FD_FILESIZE` 时才可信。
    pub declared_size: Option<u64>,
    pub is_directory: bool,
}

/// 描述字节不完整（声明的条目数超出实际长度）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct DescriptorTruncated;

fn read_u32(raw: &[u8], at: usize) -> u32 {
    let mut bytes = [0u8; 4];
    bytes.copy_from_slice(&raw[at..at + 4]);
    u32::from_le_bytes(bytes)
}

fn read_name(entry: &[u8]) -> String {
    let units: Vec<u16> = entry[FD_NAME_OFFSET..FD_NAME_OFFSET + FD_NAME_UNITS * 2]
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .take_while(|unit| *unit != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

/// 解析 `FILEGROUPDESCRIPTORW`：`cItems`（u32）后跟 `cItems` 个定长 `FILEDESCRIPTORW`。
pub(super) fn parse_file_group_descriptor(
    raw: &[u8],
) -> Result<Vec<DescriptorEntry>, DescriptorTruncated> {
    if raw.len() < DESCRIPTOR_COUNT_BYTES {
        return Err(DescriptorTruncated);
    }
    let count = read_u32(raw, 0) as usize;
    let needed = count
        .checked_mul(FILE_DESCRIPTOR_BYTES)
        .and_then(|bytes| bytes.checked_add(DESCRIPTOR_COUNT_BYTES))
        .ok_or(DescriptorTruncated)?;
    if raw.len() < needed {
        return Err(DescriptorTruncated);
    }
    let entries = raw[DESCRIPTOR_COUNT_BYTES..needed]
        .chunks_exact(FILE_DESCRIPTOR_BYTES)
        .enumerate()
        .map(|(index, entry)| {
            let flags = read_u32(entry, FD_FLAGS_OFFSET);
            let declared_size = (flags & FD_FILESIZE_FLAG != 0).then(|| {
                (u64::from(read_u32(entry, FD_SIZE_HIGH_OFFSET)) << 32)
                    | u64::from(read_u32(entry, FD_SIZE_LOW_OFFSET))
            });
            let is_directory = flags & FD_ATTRIBUTES_FLAG != 0
                && read_u32(entry, FD_ATTRIBUTES_OFFSET) & FILE_ATTRIBUTE_DIRECTORY_BIT != 0;
            DescriptorEntry {
                index,
                raw_name: read_name(entry),
                declared_size,
                is_directory,
            }
        })
        .collect();
    Ok(entries)
}

/// 净化描述里的文件名：只留最后一段（描述里的子目录写成 `dir\file`，`..\` 也一并去掉）、
/// 去控制字符与 Windows 非法字符、保留设备名加前缀；规则与手机收件（`mobile::file_name`）一致。
pub(super) fn sanitize_file_name(raw: &str) -> String {
    crate::mobile::file_name::clean_file_name(raw)
}

/// 单次粘贴的上限；默认值见 [`VirtualPasteLimits::DEFAULT`]，单测可以换小值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct VirtualPasteLimits {
    pub max_files: usize,
    pub max_file_bytes: u64,
    pub max_total_bytes: u64,
}

impl VirtualPasteLimits {
    pub const DEFAULT: Self = Self {
        max_files: VIRTUAL_PASTE_MAX_FILES,
        max_file_bytes: VIRTUAL_PASTE_MAX_FILE_BYTES,
        max_total_bytes: VIRTUAL_PASTE_MAX_TOTAL_BYTES,
    };

    /// 已读 `used` 字节后，下一个文件最多能读多少；总额度用完返回 `None`。
    pub fn next_read_cap(&self, used: u64) -> Option<u64> {
        let remaining = self.max_total_bytes.saturating_sub(used);
        (remaining > 0).then(|| remaining.min(self.max_file_bytes))
    }
}

/// 要去读内容的一项：`index` 为 `FileContents` 的 `lindex`，`name` 已净化。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct PlannedFile {
    pub index: usize,
    pub name: String,
    /// 描述里声明的大小；HGLOBAL 介质按块分配会比实际内容大，读出后按它截掉尾部。
    pub declared_size: Option<u64>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct VirtualPastePlan {
    pub accepted: Vec<PlannedFile>,
    pub skipped: Vec<VirtualPasteSkipReason>,
}

/// 按上限挑出要读的文件。目录项只是容器（其下文件另有条目），不算文件也不提示；
/// 声明大小已超单文件上限的不读，直接记 `TooLarge`；超出个数上限的记 `TooMany`。
pub(super) fn plan_virtual_files(
    entries: &[DescriptorEntry],
    limits: &VirtualPasteLimits,
) -> VirtualPastePlan {
    let mut plan = VirtualPastePlan::default();
    for entry in entries.iter().filter(|entry| !entry.is_directory) {
        if entry
            .declared_size
            .is_some_and(|size| size > limits.max_file_bytes)
        {
            plan.skipped.push(VirtualPasteSkipReason::TooLarge);
        } else if plan.accepted.len() >= limits.max_files {
            plan.skipped.push(VirtualPasteSkipReason::TooMany);
        } else {
            plan.accepted.push(PlannedFile {
                index: entry.index,
                name: sanitize_file_name(&entry.raw_name),
                declared_size: entry.declared_size,
            });
        }
    }
    plan
}

/// 最多读 `cap` 字节；内容超过 `cap` 返回 `Ok(None)`（只多读 1 字节用来判断，不整块读完）。
pub(super) fn read_capped<R: Read>(reader: R, cap: u64) -> std::io::Result<Option<Vec<u8>>> {
    let mut out = Vec::new();
    reader.take(cap.saturating_add(1)).read_to_end(&mut out)?;
    Ok((out.len() as u64 <= cap).then_some(out))
}

/// HGLOBAL 介质按块分配，尾部可能多出填充字节：有声明大小时截到声明大小（只截不补）。
pub(super) fn trim_to_declared(bytes: &mut Vec<u8>, declared_size: Option<u64>) {
    if let Some(size) = declared_size.and_then(|size| usize::try_from(size).ok()) {
        bytes.truncate(size);
    }
}

#[cfg(test)]
#[path = "virtual_files_tests.rs"]
mod tests;
