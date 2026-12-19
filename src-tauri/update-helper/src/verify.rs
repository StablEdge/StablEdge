//! 第 5 步：验签。通过之前，不调任何外部程序去碰这个文件，也不解析它的内容。
//!
//! 公钥和签名都是 Tauri 更新用的写法：minisign 的文本整个再做一次 base64。和主程序用同一个
//! 库、同一个版本（`minisign-verify`）。和主程序不一样的地方有两处，都是有意的：
//!
//! - 只收「预哈希」格式的签名，老格式算签名不对（发版工具出的都是预哈希格式）；
//! - 边读边验（`verify_stream`），不把整个包读进内存。
//!
//! 结果只有四种：通过；签名里的密钥编号和内置公钥对不上（15，给换密钥留的：跳过了过渡版本
//! 的用户会得到它，界面请他到官网下载）；内置公钥用不了（14）；其余一律是签名不对（11）。
//! 任何人都能拿一个密钥编号不同的签名触发 15，后果只是看到那句提示，什么都不会装。
//!
//! 库的行为是读源码确认的（0.2.5 的 `lib.rs`）：`verify_stream` 先比密钥编号，对不上返回
//! `UnexpectedKeyId`；再看格式，老格式返回 `UnsupportedLegacyMode`；内容不对在收尾时返回
//! `InvalidSignature`。升级这个库时要重看这三处。

use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::Path;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use minisign_verify::{Error, PublicKey, Signature};

use crate::constants_cmd::READ_CHUNK_BYTES;
use crate::report::{Failure, Outcome};

const NO_USABLE_KEY: Failure = Failure::new(Outcome::BadSystemState, "小程序内置的公钥用不了");
const BAD_SIGNATURE: Failure = Failure::new(Outcome::BadSignature, "签名不对");
const UNKNOWN_KEY: Failure = Failure::new(Outcome::UnknownKey, "签名用的不是这个小程序认识的密钥");
const UNREADABLE: Failure = Failure::new(Outcome::BadSystemState, "读不了安装包的拷贝");

/// 拆开外面那层 base64，得到 minisign 的文本。
fn unwrap_text(wrapped: &str) -> Option<String> {
    String::from_utf8(STANDARD.decode(wrapped).ok()?).ok()
}

/// 用 `pubkey` 验 `data` 的签名。两个字符串都是带着外层 base64 的原文。
pub fn verify_stream(pubkey: &str, signature: &str, mut data: impl Read) -> Result<(), Failure> {
    let key_text = unwrap_text(pubkey).ok_or(NO_USABLE_KEY)?;
    let key = PublicKey::decode(&key_text).map_err(|_| NO_USABLE_KEY)?;
    let signature_text = unwrap_text(signature).ok_or(BAD_SIGNATURE)?;
    let signature = Signature::decode(&signature_text).map_err(|_| BAD_SIGNATURE)?;
    let mut verifier = match key.verify_stream(&signature) {
        Ok(verifier) => verifier,
        Err(Error::UnexpectedKeyId) => return Err(UNKNOWN_KEY),
        Err(_) => return Err(BAD_SIGNATURE),
    };
    let mut chunk = vec![0u8; READ_CHUNK_BYTES];
    loop {
        let filled = match data.read(&mut chunk) {
            Ok(0) => break,
            Ok(filled) => filled,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err(UNREADABLE),
        };
        verifier.update(chunk.get(..filled).unwrap_or_default());
    }
    verifier.finalize().map_err(|_| BAD_SIGNATURE)
}

/// 验管理员目录里那份拷贝。
pub fn verify_file(pubkey: &str, signature: &str, package: &Path) -> Result<(), Failure> {
    let file = File::open(package).map_err(|_| UNREADABLE)?;
    verify_stream(pubkey, signature, file)
}

#[cfg(test)]
#[path = "verify_tests.rs"]
mod tests;
