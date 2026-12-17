//! 安装方式与包名校验：不合规一律拒绝（不修正、不去空白），错误码 `LOCAL_CLI_INSTALL_FAILED`。
//!
//! - 通用：只能用 `[A-Za-z0-9@/._-]`，不得以 `-` 开头（防止被安装器当成开关），长度有上限；
//! - npm 全局：`name`、`name@ver`、`@scope/name`、`@scope/name@ver`；`user/repo`、路径、URL、`git+` 都拒绝；
//! - npx：走 [`validate::npx_spec`]（`<包名>@<x.y.z>`，与手动添加 npx 条目同一规则）；
//! - pip / winget：不允许 `/` 与 `@`；
//! - 所有方式：包名本体（去掉版本 / extras）或整串以 [`LOCAL_PACKAGE_SUFFIXES`] 结尾（不区分大小写）即拒绝，
//!   防止安装器把它当本地包文件安装。

use super::super::codes::{CliError, CliResult, LOCAL_CLI_INSTALL_FAILED};
use super::super::validate;
use super::constants::{
    LOCAL_PACKAGE_SUFFIXES, NAME_FORBIDDEN_LEADS, PACKAGE_EXTRA_CHARS, PACKAGE_FORBIDDEN_LEAD,
    PACKAGE_MAX_LEN, PACKAGE_SPEC_DELIMITERS, SCOPE_MARK, SCOPE_SEPARATOR, VERSION_MARK,
};
use super::dto::{InstallSource, NpmMode};

/// 来源 + npm 方式合成的安装方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallMode {
    Winget,
    NpmGlobal,
    Npx,
    Pip,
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
    let valid = charset_ok(package)
        && match mode {
            InstallMode::NpmGlobal => npm_global_ok(package),
            InstallMode::Winget | InstallMode::Pip => segment_ok(package),
            InstallMode::Npx => false,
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
mod tests {
    use super::*;

    #[test]
    fn npm_mode_is_only_for_npm() {
        assert_eq!(
            mode_of(InstallSource::Npm, None).ok(),
            Some(InstallMode::NpmGlobal)
        );
        assert_eq!(
            mode_of(InstallSource::Npm, Some(NpmMode::Npx)).ok(),
            Some(InstallMode::Npx)
        );
        for source in [InstallSource::Winget, InstallSource::Pip] {
            for npm_mode in [NpmMode::Global, NpmMode::Npx] {
                let error = mode_of(source, Some(npm_mode)).expect_err("invalid");
                assert_eq!(error.code, Some(LOCAL_CLI_INSTALL_FAILED));
            }
        }
    }

    #[test]
    fn npm_global_accepts_plain_and_scoped_names() {
        for ok in [
            "typescript",
            "typescript@5.4.2",
            "@scope/tool",
            "@scope/tool@1.0.0",
            "pnpm@latest",
            "a.b_c-d",
        ] {
            assert!(package(InstallMode::NpmGlobal, ok).is_ok(), "{ok}");
        }
    }

    #[test]
    fn npm_global_rejects_repos_paths_urls_and_switches() {
        for bad in [
            "",
            "user/repo",
            "@scope",
            "@scope/",
            "@/x",
            "@scope/a/b",
            "./pkg",
            "../pkg",
            ".hidden",
            "_x",
            "/abs/pkg",
            "C:\\pkg",
            "git+https://x/y.git",
            "github:a/b",
            "https://x.test/a.tgz",
            "file:../pkg",
            "-g",
            "--registry=x",
            "a@-x",
            "a@1@2",
            "a b",
            "a;b",
            "a&b",
            "a\"b",
            "a%b",
            "a!b",
        ] {
            assert!(package(InstallMode::NpmGlobal, bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn pip_and_winget_reject_slash_and_at() {
        for mode in [InstallMode::Pip, InstallMode::Winget] {
            for ok in ["httpie", "GitHub.cli", "Microsoft.PowerShell", "ruff"] {
                assert!(package(mode, ok).is_ok(), "{ok}");
            }
            for bad in [
                "a/b", "a@1", "@x", "-x", "", "a==1", "a b", ".x", "x\n", "git+x",
            ] {
                assert!(package(mode, bad).is_err(), "{bad:?}");
            }
        }
    }

    const ALL_MODES: [InstallMode; 4] = [
        InstallMode::Winget,
        InstallMode::NpmGlobal,
        InstallMode::Npx,
        InstallMode::Pip,
    ];

    fn assert_local_rejected(mode: InstallMode, bad: &str) {
        let error = package(mode, bad).expect_err(bad);
        assert_eq!(
            error.code,
            Some(LOCAL_CLI_INSTALL_FAILED),
            "{mode:?} {bad:?}"
        );
        assert!(error.message.contains("不接受本地包文件"), "{bad:?}");
    }

    #[test]
    fn every_local_package_suffix_is_rejected_in_every_mode() {
        for suffix in LOCAL_PACKAGE_SUFFIXES {
            let upper = suffix.to_ascii_uppercase();
            let mixed: String = suffix
                .chars()
                .enumerate()
                .map(|(i, c)| {
                    if i % 2 == 0 {
                        c.to_ascii_uppercase()
                    } else {
                        c
                    }
                })
                .collect();
            for written in [suffix.to_string(), upper, mixed] {
                for bad in [
                    format!("foo{written}"),
                    format!("foo{written}@1.0"),
                    format!("foo{written}@1.0.0"),
                    format!("@scope/foo{written}"),
                    format!("@scope/foo{written}@1.0.0"),
                    format!("pkg{written}==1"),
                    format!("pkg{written}[extra]"),
                ] {
                    for mode in ALL_MODES {
                        assert_local_rejected(mode, &bad);
                    }
                }
            }
        }
    }

    #[test]
    fn local_package_examples_are_rejected() {
        for bad in [
            "foo.tgz",
            "x.tar",
            "Foo.TGZ@1.0",
            "a.Tar.Gz",
            "b.whl",
            "c.ZIP",
            "d.egg",
        ] {
            assert_local_rejected(InstallMode::NpmGlobal, bad);
            assert_local_rejected(InstallMode::Pip, bad);
            assert_local_rejected(InstallMode::Winget, bad);
        }
        assert_local_rejected(InstallMode::Pip, "pkg.whl==1");
        assert_local_rejected(InstallMode::NpmGlobal, "foo.tgz@1.0");
    }

    #[test]
    fn registry_names_still_pass_local_file_check() {
        for ok in [
            "typescript",
            "@scope/pkg",
            "@scope/pkg@1.0.0",
            "tar",
            "zip-cli",
            "whl.tools",
        ] {
            assert!(package(InstallMode::NpmGlobal, ok).is_ok(), "{ok}");
        }
        for ok in ["black==24.1.0", "black", "tarfile-x", "egg"] {
            assert!(!looks_like_local_file(ok), "{ok}");
        }
        assert!(package(InstallMode::Pip, "black").is_ok());
        assert!(package(InstallMode::Npx, "cowsay@1.6.0").is_ok());
    }

    #[test]
    fn npx_uses_the_npx_spec_rule() {
        assert!(package(InstallMode::Npx, "cowsay@1.6.0").is_ok());
        for bad in ["cowsay", "cowsay@latest", "", "user/repo@1.0.0"] {
            let error = package(InstallMode::Npx, bad).expect_err("invalid");
            assert_eq!(error.code, Some(LOCAL_CLI_INSTALL_FAILED), "{bad:?}");
        }
    }
}
