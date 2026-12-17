//! 字体文件头、表目录与 `name` 表（方案 3.3「字体」：只读这几处，不整份解析）。
//! 读数与族名解码原在 `commands/ui_font.rs`，挪到这里由界面字体与主题字体共用。

use super::constants::{MAX_FONT_NAME_TABLE_BYTES, MAX_FONT_TABLES};
use super::sniff::Sniffed;
use std::io::Read;

const SFNT_HEADER_BYTES: usize = 12;
const SFNT_RECORD_BYTES: usize = 16;
const SFNT_NUM_TABLES_OFFSET: usize = 4;
const RECORD_OFFSET_FIELD: usize = 8;
const RECORD_LENGTH_FIELD: usize = 12;
const NAME_TAG: &[u8] = b"name";
const WOFF2_HEADER_BYTES: usize = 48;
const WOFF2_NUM_TABLES_OFFSET: usize = 12;
const NAME_RECORD_BYTES: usize = 12;
const NAME_RECORDS_START: usize = 6;
const NAME_ID_FAMILY: u16 = 1;
const NAME_ID_TYPOGRAPHIC_FAMILY: u16 = 16;
const PLATFORM_UNICODE: u16 = 0;
const PLATFORM_WINDOWS: u16 = 3;

pub(crate) fn read_u16(data: &[u8], offset: usize) -> Option<u16> {
    let bytes: [u8; 2] = data.get(offset..offset.checked_add(2)?)?.try_into().ok()?;
    Some(u16::from_be_bytes(bytes))
}

pub(crate) fn read_u32(data: &[u8], offset: usize) -> Option<usize> {
    let bytes: [u8; 4] = data.get(offset..offset.checked_add(4)?)?.try_into().ok()?;
    Some(u32::from_be_bytes(bytes) as usize)
}

fn decode_name(bytes: &[u8], platform: u16) -> String {
    if platform == PLATFORM_WINDOWS || platform == PLATFORM_UNICODE {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
            .collect();
        return String::from_utf16_lossy(&units)
            .replace('\0', "")
            .trim()
            .to_string();
    }
    String::from_utf8_lossy(bytes)
        .replace('\0', "")
        .trim()
        .to_string()
}

/// 从 `name` 表取字体族名（优先 Typographic Family、Windows 平台），统一成小写单空格。
pub(crate) fn family_from_name_table(table: &[u8]) -> Option<String> {
    let count = read_u16(table, 2)? as usize;
    let string_offset = read_u16(table, 4)? as usize;
    let mut best: Option<(u16, String)> = None;
    for index in 0..count {
        let record = NAME_RECORDS_START + index * NAME_RECORD_BYTES;
        let platform = read_u16(table, record)?;
        let name_id = read_u16(table, record + 6)?;
        if name_id != NAME_ID_TYPOGRAPHIC_FAMILY && name_id != NAME_ID_FAMILY {
            continue;
        }
        let length = read_u16(table, record + 8)? as usize;
        let offset = read_u16(table, record + 10)? as usize;
        let start = string_offset + offset;
        let bytes = table.get(start..start + length)?;
        let text = decode_name(bytes, platform);
        if text.is_empty() {
            continue;
        }
        let rank = (if name_id == NAME_ID_TYPOGRAPHIC_FAMILY {
            0
        } else {
            2
        }) + (if platform == PLATFORM_WINDOWS { 0 } else { 1 });
        if best.as_ref().is_none_or(|(current, _)| rank < *current) {
            best = Some((rank, text));
        }
    }
    best.map(|(_, text)| {
        text.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    })
}

fn read_exact_vec<R: Read + ?Sized>(reader: &mut R, len: usize) -> Result<Vec<u8>, String> {
    let mut buffer = vec![0u8; len];
    reader
        .read_exact(&mut buffer)
        .map_err(|_| "字体文件被截断".to_string())?;
    Ok(buffer)
}

/// 顺序读字体，校验表目录并取族名。`total_len` 是文件总字节数，用来查表的位置是否越界。
/// 只读到 `name` 表为止，后面的字节不读（大小不限的字体也只花一小段内存）。
pub fn inspect_font<R: Read + ?Sized>(
    reader: &mut R,
    sniffed: Sniffed,
    total_len: u64,
) -> Result<Option<String>, String> {
    match sniffed {
        Sniffed::Woff2 => {
            let header = read_exact_vec(reader, WOFF2_HEADER_BYTES)?;
            let tables = read_u16(&header, WOFF2_NUM_TABLES_OFFSET).unwrap_or(0) as usize;
            if tables == 0 || tables > MAX_FONT_TABLES {
                return Err("WOFF2 表目录不合法".into());
            }
            Ok(None)
        }
        Sniffed::Sfnt => inspect_sfnt(reader, total_len),
        _ => Err("不是字体文件".into()),
    }
}

fn inspect_sfnt<R: Read + ?Sized>(
    reader: &mut R,
    total_len: u64,
) -> Result<Option<String>, String> {
    let header = read_exact_vec(reader, SFNT_HEADER_BYTES)?;
    let tables = read_u16(&header, SFNT_NUM_TABLES_OFFSET).unwrap_or(0) as usize;
    if tables == 0 || tables > MAX_FONT_TABLES {
        return Err("字体表目录不合法".into());
    }
    let directory = read_exact_vec(reader, tables * SFNT_RECORD_BYTES)?;
    let consumed = (SFNT_HEADER_BYTES + directory.len()) as u64;
    let mut name_table: Option<(u64, u64)> = None;
    for index in 0..tables {
        let record = index * SFNT_RECORD_BYTES;
        let offset =
            read_u32(&directory, record + RECORD_OFFSET_FIELD).ok_or("字体表目录不合法")? as u64;
        let length =
            read_u32(&directory, record + RECORD_LENGTH_FIELD).ok_or("字体表目录不合法")? as u64;
        if offset.checked_add(length).is_none_or(|end| end > total_len) {
            return Err("字体表超出文件范围".into());
        }
        if directory.get(record..record + NAME_TAG.len()) == Some(NAME_TAG) {
            name_table = Some((offset, length));
        }
    }
    let Some((offset, length)) = name_table else {
        return Err("字体缺少 name 表".into());
    };
    if offset < consumed || length > MAX_FONT_NAME_TABLE_BYTES {
        return Err("字体 name 表位置不合法".into());
    }
    std::io::copy(
        &mut Read::take(&mut *reader, offset - consumed),
        &mut std::io::sink(),
    )
    .map_err(|_| "字体文件读取失败".to_string())?;
    let table = read_exact_vec(reader, length as usize)?;
    Ok(family_from_name_table(&table))
}
