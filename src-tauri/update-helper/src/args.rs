//! 参数解析（纯函数，不碰系统）。
//!
//! 调用方式只有一种：
//!
//! ```text
//! stabledge-update-helper install --package <绝对路径> --signature <签名字符串>
//! ```
//!
//! 调用方是任何一个能跑 pkexec 的本机程序，所以一律从严：只有 `install` 一个子命令，只有
//! 这两个参数，各出现一次；多了、少了、不认识的、`--名字=值` 的写法一律拒绝，不做任何猜测。
//! 不接受下载地址，不接受任何会传给 apt、dnf 的选项。
//!
//! 这里只看参数的写法。文件是不是普通文件、归谁所有，在打开以后查（staging.rs）。

use std::ffi::OsString;
use std::os::unix::ffi::OsStrExt;
use std::path::PathBuf;

use crate::constants::{
    BASE64_EXTRA_BYTES, MAX_PATH_BYTES, MAX_SIGNATURE_BYTES, OPT_PACKAGE, OPT_SIGNATURE,
    PATH_ROOT_BYTE, SUBCOMMAND_INSTALL,
};
use crate::report::{Failure, Outcome};

/// C 字符串的结束符，路径里不能有。
const NUL_BYTE: u8 = 0;

/// 解析后的 `install` 参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallArgs {
    /// 调用方给的安装包路径，绝对路径。只用来打开一次。
    pub package: PathBuf,
    /// 更新清单里的签名字符串原文（base64）。
    pub signature: String,
}

fn bad(reason: &'static str) -> Failure {
    Failure::new(Outcome::BadRequest, reason)
}

/// 解析命令行（不含程序名）。
pub fn parse(raw: Vec<OsString>) -> Result<InstallArgs, Failure> {
    let mut items = raw.into_iter();
    match items.next() {
        Some(command) if command == SUBCOMMAND_INSTALL => {}
        _ => return Err(bad("只支持 install 子命令")),
    }
    let mut package: Option<OsString> = None;
    let mut signature: Option<OsString> = None;
    while let Some(name) = items.next() {
        let slot = if name == OPT_PACKAGE {
            &mut package
        } else if name == OPT_SIGNATURE {
            &mut signature
        } else {
            return Err(bad("有不认识的参数"));
        };
        if slot.is_some() {
            return Err(bad("同一个参数出现了两次"));
        }
        let Some(value) = items.next() else {
            return Err(bad("参数后面缺少取值"));
        };
        *slot = Some(value);
    }
    let package = check_package(package.ok_or_else(|| bad("缺少 --package"))?)?;
    let signature = check_signature(signature.ok_or_else(|| bad("缺少 --signature"))?)?;
    Ok(InstallArgs { package, signature })
}

fn check_package(value: OsString) -> Result<PathBuf, Failure> {
    let bytes = value.as_bytes();
    if bytes.first() != Some(&PATH_ROOT_BYTE) {
        return Err(bad("--package 必须是绝对路径"));
    }
    if bytes.len() > MAX_PATH_BYTES {
        return Err(bad("--package 太长"));
    }
    if bytes.contains(&NUL_BYTE) {
        return Err(bad("--package 里有不允许的字符"));
    }
    Ok(PathBuf::from(value))
}

fn check_signature(value: OsString) -> Result<String, Failure> {
    let Ok(text) = value.into_string() else {
        return Err(bad("--signature 只能是 base64 字符"));
    };
    if text.is_empty() {
        return Err(bad("--signature 是空的"));
    }
    if text.len() > MAX_SIGNATURE_BYTES {
        return Err(bad("--signature 太长"));
    }
    let allowed = |byte: u8| byte.is_ascii_alphanumeric() || BASE64_EXTRA_BYTES.contains(&byte);
    if !text.bytes().all(allowed) {
        return Err(bad("--signature 只能是 base64 字符"));
    }
    Ok(text)
}

#[cfg(test)]
#[path = "args_tests.rs"]
mod tests;
