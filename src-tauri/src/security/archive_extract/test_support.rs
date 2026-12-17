//! 解包上限测试共用的 zip 构造工具（仅测试编译）。内容一律是无意义的占位字节。

use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;

pub(crate) const MIB: usize = 1024 * 1024;

/// 现场构造 zip；名字以 `/` 结尾的条目写成目录。
pub(crate) fn build_zip(entries: &[(&str, Vec<u8>)], method: CompressionMethod) -> Vec<u8> {
    let options = SimpleFileOptions::default().compression_method(method);
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in entries {
        if name.ends_with('/') {
            writer.add_directory(*name, options).expect("zip dir");
        } else {
            writer.start_file(*name, options).expect("zip entry");
            writer.write_all(content).expect("zip content");
        }
    }
    writer.finish().expect("finish").into_inner()
}

/// 一个高压缩比条目：4 MiB 全零，deflate 后只有几 KiB，压缩比远超默认上限。
pub(crate) fn zeros_entry() -> Vec<u8> {
    vec![0; 4 * MIB]
}

fn read_u16(bytes: &[u8], at: usize) -> usize {
    u16::from_le_bytes([bytes[at], bytes[at + 1]]) as usize
}

fn read_u32(bytes: &[u8], at: usize) -> usize {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]) as usize
}

/// 把每个条目在中央目录与本地头里声明的解压大小都改成 `declared`，模拟虚报 size 的包。
/// 只解析 [`build_zip`] 构造的无注释、非 zip64 小包。
pub(crate) fn forge_declared_size(bytes: &mut [u8], declared: u32) {
    const EOCD_LEN: usize = 22;
    const CENTRAL_HEADER_LEN: usize = 46;
    const CENTRAL_SIZE_AT: usize = 24;
    const LOCAL_SIZE_AT: usize = 22;
    let eocd = bytes.len() - EOCD_LEN;
    assert_eq!(read_u32(bytes, eocd), 0x0605_4b50, "EOCD signature");
    let count = read_u16(bytes, eocd + 10);
    let mut at = read_u32(bytes, eocd + 16);
    for _ in 0..count {
        assert_eq!(read_u32(bytes, at), 0x0201_4b50, "central header signature");
        let local = read_u32(bytes, at + 42);
        assert_eq!(
            read_u32(bytes, local),
            0x0403_4b50,
            "local header signature"
        );
        let size = declared.to_le_bytes();
        bytes[at + CENTRAL_SIZE_AT..at + CENTRAL_SIZE_AT + 4].copy_from_slice(&size);
        bytes[local + LOCAL_SIZE_AT..local + LOCAL_SIZE_AT + 4].copy_from_slice(&size);
        let variable =
            read_u16(bytes, at + 28) + read_u16(bytes, at + 30) + read_u16(bytes, at + 32);
        at += CENTRAL_HEADER_LEN + variable;
    }
}
