//! 认文件头、解析查询工具的输出（纯函数，不碰系统）。调查询工具的是 package.rs。
//!
//! 一律从严：格式和我们给的查询格式差一点就算认不出，不做任何猜测。输出末尾的换行只去
//! 一个（version.rs 见到任何空白都拒，两件事分开）。
//!
//! 只解析标准输出。签过名、没导入公钥的 rpm 会在标准错误多打一行警告，那不算失败，
//! sys.rs 根本不收标准错误。

use crate::constants::{DEB_MAGIC, RPM_MAGIC};
use crate::constants_cmd::{
    DEB_FIELD_ARCH, DEB_FIELD_DELIMITER, DEB_FIELD_INSTALLED_SIZE, DEB_FIELD_PACKAGE,
    DEB_FIELD_VERSION, DEB_INSTALLED_SIZE_UNIT_BYTES, FIELD_SEPARATOR, LINE_END, RPM_FILE_FIELDS,
    SIZE_MAX_DIGITS,
};

/// 包的类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PkgKind {
    Deb,
    Rpm,
}

/// 一个版本的写法，原样保存查询工具给的字符串。合不合格式由 version.rs 判断；这里只用来
/// 比「是不是同一个版本」（装完确认时用）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PkgId {
    /// deb 的 Version 字段，比如 `0.4.5-2`。
    Deb(String),
    /// rpm 的 VERSION 和 RELEASE。
    Rpm { version: String, release: String },
}

/// 包里写的那几项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CandidateFields {
    pub name: String,
    pub arch: String,
    /// rpm 的 epoch（`%{EPOCHNUM}` 打出来的原文）；deb 没有这一项。
    pub epoch: Option<String>,
    pub id: PkgId,
    /// 装上以后占多少字节。
    pub installed_bytes: u64,
}

/// 按文件头认类型。认不出返回 `None`。
pub fn detect_kind(head: &[u8]) -> Option<PkgKind> {
    if head.starts_with(DEB_MAGIC) {
        Some(PkgKind::Deb)
    } else if head.starts_with(RPM_MAGIC) {
        Some(PkgKind::Rpm)
    } else {
        None
    }
}

/// 去掉末尾的一个换行，没有就原样返回。
fn strip_one_line_end(text: &str) -> &str {
    text.strip_suffix(LINE_END).unwrap_or(text)
}

/// 大小：纯 ASCII 数字，位数有上限。
fn parse_size(text: &str) -> Option<u64> {
    if text.is_empty() || text.len() > SIZE_MAX_DIGITS {
        return None;
    }
    if !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse::<u64>().ok()
}

/// `dpkg-query` 的输出：「状态<制表符>版本」，没有结尾的换行。返回（状态，版本）。
pub fn parse_deb_installed(stdout: &[u8]) -> Option<(String, PkgId)> {
    let text = std::str::from_utf8(stdout).ok()?;
    let (status, version) = text.split_once(FIELD_SEPARATOR)?;
    Some((status.to_owned(), PkgId::Deb(version.to_owned())))
}

/// `rpm -q` 的输出：每个已装的版本一行「VERSION<制表符>RELEASE」。正好一行才认；
/// 查出两个版本（上次装到一半）返回 `None`。
pub fn parse_rpm_installed(stdout: &[u8]) -> Option<PkgId> {
    let text = strip_one_line_end(std::str::from_utf8(stdout).ok()?);
    if text.contains(LINE_END) {
        return None;
    }
    let (version, release) = text.split_once(FIELD_SEPARATOR)?;
    Some(PkgId::Rpm {
        version: version.to_owned(),
        release: release.to_owned(),
    })
}

/// `dpkg-deb -f <包> Package Version Architecture Installed-Size` 的输出：每行
/// 「字段名: 值」，顺序是包里写的顺序。四项各正好一行，多一行别的、少一项、重复都不认。
pub fn parse_deb_fields(stdout: &[u8]) -> Option<CandidateFields> {
    let text = strip_one_line_end(std::str::from_utf8(stdout).ok()?);
    let mut name: Option<&str> = None;
    let mut version: Option<&str> = None;
    let mut arch: Option<&str> = None;
    let mut size: Option<&str> = None;
    for line in text.split(LINE_END) {
        let (field, value) = line.split_once(DEB_FIELD_DELIMITER)?;
        let slot = match field {
            DEB_FIELD_PACKAGE => &mut name,
            DEB_FIELD_VERSION => &mut version,
            DEB_FIELD_ARCH => &mut arch,
            DEB_FIELD_INSTALLED_SIZE => &mut size,
            _ => return None,
        };
        if slot.replace(value).is_some() {
            return None;
        }
    }
    Some(CandidateFields {
        name: name?.to_owned(),
        arch: arch?.to_owned(),
        epoch: None,
        id: PkgId::Deb(version?.to_owned()),
        installed_bytes: parse_size(size?)?.checked_mul(DEB_INSTALLED_SIZE_UNIT_BYTES)?,
    })
}

/// `rpm -qp` 的输出：一行，六项用制表符隔开（顺序见 `RPM_QUERY_FILE_ARGS`）。
pub fn parse_rpm_fields(stdout: &[u8]) -> Option<CandidateFields> {
    let text = strip_one_line_end(std::str::from_utf8(stdout).ok()?);
    if text.contains(LINE_END) {
        return None;
    }
    let fields: Vec<&str> = text.split(FIELD_SEPARATOR).collect();
    let [name, epoch, version, release, arch, size]: [&str; RPM_FILE_FIELDS] =
        fields.try_into().ok()?;
    Some(CandidateFields {
        name: name.to_owned(),
        arch: arch.to_owned(),
        epoch: Some(epoch.to_owned()),
        id: PkgId::Rpm {
            version: version.to_owned(),
            release: release.to_owned(),
        },
        installed_bytes: parse_size(size)?,
    })
}

#[cfg(test)]
#[path = "package_parse_tests.rs"]
mod tests;
