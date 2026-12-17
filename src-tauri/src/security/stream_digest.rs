//! 流式 sha256（Q-75）：固定大小的缓冲把字节喂给 hasher，或边复制边算。
//!
//! 内存占用只有一块缓冲，与文件大小无关；Skill 安装 staging、Skill 目录哈希
//! （`commands::skills::db::upsert`）与解包核心（`archive_extract`）共用这一份实现和缓冲常量。

use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};

/// 流式读写的缓冲大小。
pub const STREAM_BUFFER_BYTES: usize = 64 * 1024;

/// 把 `reader` 剩余字节全部喂给 `hasher`，返回读到的字节数。
pub fn feed_reader<R: Read + ?Sized>(reader: &mut R, hasher: &mut Sha256) -> io::Result<u64> {
    let mut buffer = vec![0u8; STREAM_BUFFER_BYTES];
    let mut total = 0u64;
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) => return Ok(total),
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        hasher.update(&buffer[..read]);
        total = total.saturating_add(read as u64);
    }
}

/// 读完 `reader`，返回（字节数，sha256）。
pub fn digest_reader<R: Read + ?Sized>(reader: &mut R) -> io::Result<(u64, [u8; 32])> {
    let mut hasher = Sha256::new();
    let size = feed_reader(reader, &mut hasher)?;
    Ok((size, hasher.finalize().into()))
}

/// 把 `reader` 复制到 `writer` 并同时算 sha256，源文件只读一遍。返回（字节数，sha256）。
pub fn copy_and_hash<R: Read + ?Sized, W: Write + ?Sized>(
    reader: &mut R,
    writer: &mut W,
) -> io::Result<(u64, [u8; 32])> {
    let mut hashing = HashingWriter::new(writer);
    io::copy(reader, &mut hashing)?;
    let (_, size, sha256) = hashing.finish();
    Ok((size, sha256))
}

/// 写穿到 `inner` 的同时累计字节数与 sha256；只统计 `inner` 实际接受的字节。
pub struct HashingWriter<W> {
    inner: W,
    hasher: Sha256,
    written: u64,
}

impl<W: Write> HashingWriter<W> {
    pub fn new(inner: W) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
            written: 0,
        }
    }

    /// 交回内层 writer，并给出（字节数，sha256）。不会自动 flush。
    pub fn finish(self) -> (W, u64, [u8; 32]) {
        (self.inner, self.written, self.hasher.finalize().into())
    }
}

impl<W: Write> Write for HashingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let accepted = self.inner.write(buf)?;
        self.hasher.update(&buf[..accepted]);
        self.written = self.written.saturating_add(accepted as u64);
        Ok(accepted)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

/// 32 字节摘要转小写十六进制。
pub fn to_hex(digest: &[u8; 32]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 跨越多块缓冲的占位内容，覆盖分块边界。
    fn sample() -> Vec<u8> {
        (0..STREAM_BUFFER_BYTES * 2 + 7)
            .map(|index| (index % 251) as u8)
            .collect()
    }

    #[test]
    fn digest_reader_matches_one_shot_sha256() {
        let data = sample();
        let (size, digest) = digest_reader(&mut data.as_slice()).expect("digest");
        assert_eq!(size, data.len() as u64);
        let expected: [u8; 32] = Sha256::digest(&data).into();
        assert_eq!(digest, expected);
    }

    #[test]
    fn copy_and_hash_copies_bytes_and_hashes_once() {
        let data = sample();
        let mut out = Vec::new();
        let (size, digest) = copy_and_hash(&mut data.as_slice(), &mut out).expect("copy");
        assert_eq!(out, data);
        assert_eq!(size, data.len() as u64);
        assert_eq!(digest, <[u8; 32]>::from(Sha256::digest(&data)));
    }

    #[test]
    fn empty_input_hashes_to_sha256_of_nothing() {
        let (size, digest) = digest_reader(&mut io::empty()).expect("digest");
        assert_eq!(size, 0);
        assert_eq!(
            to_hex(&digest),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn hashing_writer_counts_only_accepted_bytes() {
        let mut writer = HashingWriter::new(Vec::new());
        writer.write_all(b"abc").expect("write");
        let (inner, size, digest) = writer.finish();
        assert_eq!(inner, b"abc");
        assert_eq!(size, 3);
        assert_eq!(digest, <[u8; 32]>::from(Sha256::digest(b"abc")));
    }
}
