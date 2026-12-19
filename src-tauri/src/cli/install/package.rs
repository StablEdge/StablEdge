//! 安装方式与包名校验：不合规一律拒绝（不修正、不去空白），错误码 `LOCAL_CLI_INSTALL_FAILED`。
//!
//! - 通用：只能用 `[A-Za-z0-9@/._-]`，不得以 `-` 开头（防止被安装器当成开关），长度有上限；
//! - npm 全局：`name`、`name@ver`、`@scope/name`、`@scope/name@ver`；`user/repo`、路径、URL、`git+` 都拒绝；
//! - npx：走 [`validate::npx_spec`]（`<包名>@<x.y.z>`，与手动添加 npx 条目同一规则）；
//! - pip / winget：不允许 `/` 与 `@`；
//! - 系统包管理器：走 [`system_pkg::package`]（一个不带版本、不带通配的包名）；
//! - 所有方式：包名本体（去掉版本 / extras）或整串以 [`LOCAL_PACKAGE_SUFFIXES`] 结尾（不区分大小写）即拒绝，
//!   防止安装器把它当本地包文件安装。

use super::super::codes::{CliError, CliResult, LOCAL_CLI_INSTALL_FAILED};
use super::super::validate;
use super::constants::{
    LOCAL_PACKAGE_SUFFIXES, NAME_FORBIDDEN_LEADS, PACKAGE_EXTRA_CHARS, PACKAGE_FORBIDDEN_LEAD,
    PACKAGE_MAX_LEN, PACKAGE_SPEC_DELIMITERS, SCOPE_MARK, SCOPE_SEPARATOR, VERSION_MARK,
};
use super::dto::{InstallSource, NpmMode};
use super::system_pkg;

/// 来源 + npm 方式合成的安装方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallMode {
    Winget,
    NpmGlobal,
    Npx,
    Pip,
    System,
}

pub(super) fn failed(message: impl Into<String>) -> CliError {
    CliError::coded(LOCAL_CLI_INSTALL_FAILED, message)
}

/// `npm_mode` 只对 npm 有意义：其他来源带了即拒绝；npm 省略按全局。
pub fn mode_of(source: InstallSource, npm_mode: Option<NpmMode>) -> CliResult<InstallMode> {
    match (source, npm_mode) {
        (InstallSource::Npm, None | Some(NpmMode::Global)) => Ok(InstallMode::NpmGlobal),
        (InstallSource::Npm, Some(NpmMode::Npx)) => Ok(InstallMode::Npx),
        (_, Some(_)) => Err(failed("npm_mode is only valid when source is npm")),
        (InstallSource::Winget, None) => Ok(InstallMode::Winget),
        (InstallSource::Pip, None) => Ok(InstallMode::Pip),
        (InstallSource::System, None) => Ok(InstallMode::System),
    }
}

fn charset_ok(package: &str) -> bool {
    !package.is_empty()
        && package.len() <= PACKAGE_MAX_LEN
        && !package.starts_with(PACKAGE_FORBIDDEN_LEAD)
        && package
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || PACKAGE_EXTRA_CHARS.contains(&c))
}

/// 包名段：非空、不以 `.` / `_` / `-` 开头、不含 `/` 与 `@`。
fn segment_ok(segment: &str) -> bool {
    segment
        .chars()
        .next()
        .is_some_and(|c| !NAME_FORBIDDEN_LEADS.contains(&c) && c != PACKAGE_FORBIDDEN_LEAD)
        && !segment.contains([SCOPE_SEPARATOR, VERSION_MARK])
}

/// 版本段（`@` 之后）：非空、不以 `-` 开头、不含 `/` 与 `@`。
fn version_ok(version: &str) -> bool {
    !version.is_empty()
        && !version.starts_with(PACKAGE_FORBIDDEN_LEAD)
        && !version.contains([SCOPE_SEPARATOR, VERSION_MARK])
}

/// `name[@ver]`：只允许一个版本分隔符。
fn name_with_version_ok(text: &str) -> bool {
    match text.split_once(VERSION_MARK) {
        Some((name, version)) => segment_ok(name) && version_ok(version),
        None => segment_ok(text),
    }
}

fn npm_global_ok(package: &str) -> bool {
    match package.strip_prefix(SCOPE_MARK) {
        Some(rest) => rest
            .split_once(SCOPE_SEPARATOR)
            .is_some_and(|(scope, tail)| segment_ok(scope) && name_with_version_ok(tail)),
        None => name_with_version_ok(package),
    }
}

fn has_local_suffix(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    LOCAL_PACKAGE_SUFFIXES
        .iter()
        .any(|suffix| lower.ends_with(suffix))
}

/// 整串、npm 版本前的名字（跳过开头的 scope `@`）、pip 版本约束 / extras 前的名字，
/// 任一以本地包后缀结尾即视为本地包文件。
fn looks_like_local_file(package: &str) -> bool {
    let scope_len = usize::from(package.starts_with(SCOPE_MARK));
    let npm_name = package[scope_len..]
        .split_once(VERSION_MARK)
        .map_or(package, |(name, _)| &package[..scope_len + name.len()]);
    let pip_name = package
        .split(PACKAGE_SPEC_DELIMITERS)
        .next()
        .unwrap_or(package);
    [package, npm_name, pip_name]
        .iter()
        .any(|text| has_local_suffix(text))
}

/// 校验包名；返回原样的包名（不做任何修正）。
pub fn package(mode: InstallMode, package: &str) -> CliResult<String> {
    if looks_like_local_file(package) {
        return Err(failed(format!(
            "package `{package}` looks like a local package file: local package files are not \
             accepted, use a registry package name (不接受本地包文件，请用注册表包名)"
        )));
    }
    if mode == InstallMode::Npx {
        return validate::npx_spec(Some(package))
            .map_err(|error| failed(error.message))?
            .ok_or_else(|| failed("package is required"));
    }
    if mode == InstallMode::System {
        return system_pkg::package(package);
    }
    let valid = charset_ok(package)
        && match mode {
            InstallMode::NpmGlobal => npm_global_ok(package),
            InstallMode::Winget | InstallMode::Pip => segment_ok(package),
            InstallMode::Npx | InstallMode::System => false,
        };
    if valid {
        Ok(package.to_owned())
    } else {
        Err(failed(format!(
            "package `{package}` is not accepted for this installer: use a plain registry name \
             ([A-Za-z0-9@/._-], no paths, URLs or user/repo)"
        )))
    }
}

#[cfg(test)]
#[path = "package_tests.rs"]
mod tests;
