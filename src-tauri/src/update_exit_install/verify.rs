//! 启动内核之前再核对一次安装包：下载时验过签名，但文件在磁盘上可能放了很久。
//! 退出时静默安装和后台下载那一侧（`crate::update_staging`）共用这一份。

use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

use sha2::{Digest, Sha256};

use super::constants::HASH_READ_CHUNK_BYTES;

/// 文件内容的 SHA-256，小写十六进制。分块读，不把整个安装包读进内存。
pub(crate) fn sha256_hex(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut chunk = vec![0u8; HASH_READ_CHUNK_BYTES];
    loop {
        let read = file.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        hasher.update(&chunk[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 文件是否还是落盘时的那一份。十六进制不分大小写。
pub(crate) fn file_matches(path: &Path, expected_sha256: &str) -> io::Result<bool> {
    Ok(sha256_hex(path)?.eq_ignore_ascii_case(expected_sha256.trim()))
}
