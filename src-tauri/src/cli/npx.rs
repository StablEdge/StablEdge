//! npx 条目（契约 `w4a-cli-contract.md` §2.1）：spec 校验、检测、调用写法。
//!
//! - spec 只认 `<包名>@<x.y.z[-pre]>`：包名按 npm 规则只能小写、可带 `@scope/`；`latest`、范围、
//!   `git+` / `http(s):` / `file:`、本地路径、空白与 shell 元字符都过不了 [`parse_spec`]；
//! - 检测：本机找不到 npx 记 `not_found`；否则不经 shell 跑 `npm view <spec> version`，
//!   回的版本与 spec 一致记 `on_demand`，查不到、不一致或超时记 `error`。不下载、不安装。

use super::codes::{CliError, CliResult};
use super::constants::{
    NPM_COMMAND, NPM_VIEW_ARG, NPM_VIEW_FIELD, NPM_VIEW_TIMEOUT, NPX_COMMAND,
    NPX_IGNORE_SCRIPTS_FLAG, NPX_SPEC_PACKAGE_GROUP, NPX_SPEC_PATTERN, NPX_SPEC_VERSION_GROUP,
    NPX_YES_FLAG,
};
use super::detect::{self, Detection};
use super::types::CliToolStatus;
use regex::Regex;
use std::path::Path;
use std::sync::LazyLock;

static SPEC_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(NPX_SPEC_PATTERN).expect("valid npx spec regex"));

/// 校验通过的 spec：包名与精确版本。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NpxSpec {
    pub package: String,
    pub version: String,
}

/// 纯函数：整串匹配 [`NPX_SPEC_PATTERN`]（与前端正则同一条规则），不合规一律拒绝（不修正、不去空白）。
pub fn parse_spec(spec: &str) -> CliResult<NpxSpec> {
    let captures = SPEC_RE.captures(spec).ok_or_else(|| {
        CliError::invalid(format!(
            "npx spec `{spec}` must be <package>@<x.y.z[-pre]> (lowercase package, optional @scope/)"
        ))
    })?;
    let group = |name: &str| captures.name(name).map_or("", |m| m.as_str()).to_owned();
    Ok(NpxSpec {
        package: group(NPX_SPEC_PACKAGE_GROUP),
        version: group(NPX_SPEC_VERSION_GROUP),
    })
}

/// 调用写法：`npx --yes <spec>`；ignore_scripts 为真时在 spec 前加 `--ignore-scripts`。
pub fn invocation(spec: &str, ignore_scripts: bool) -> String {
    if ignore_scripts {
        format!("{NPX_COMMAND} {NPX_YES_FLAG} {NPX_IGNORE_SCRIPTS_FLAG} {spec}")
    } else {
        format!("{NPX_COMMAND} {NPX_YES_FLAG} {spec}")
    }
}

/// 检测一个 npx 条目；`path` 填本机 npx 的路径，`version` 取 spec 里的版本。
pub async fn detect(spec: &str, user_root: &Path) -> Detection {
    let Ok(parsed) = parse_spec(spec) else {
        return Detection {
            path: None,
            version: None,
            status: CliToolStatus::Error,
        };
    };
    let path_var = detect::search_path(user_root);
    let Some(npx) = detect::locate(NPX_COMMAND, None, path_var.as_deref()) else {
        return Detection::not_found();
    };
    let confirmed = match detect::locate(NPM_COMMAND, None, path_var.as_deref()) {
        Some(npm) => {
            let args = [NPM_VIEW_ARG, spec, NPM_VIEW_FIELD];
            detect::run_probe(&npm, &args, NPM_VIEW_TIMEOUT, path_var.as_deref())
                .await
                .filter(|out| out.status.success())
                .and_then(|out| detect::first_line(&out.stdout))
                .is_some_and(|line| line == parsed.version)
        }
        None => false,
    };
    if !confirmed {
        tracing::debug!(package = %parsed.package, "npm view did not confirm the pinned version");
    }
    Detection {
        path: Some(npx.display().to_string()),
        version: Some(parsed.version),
        status: if confirmed {
            CliToolStatus::OnDemand
        } else {
            CliToolStatus::Error
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_specs_are_accepted() {
        for (spec, package, version) in [
            ("cowsay@1.6.0", "cowsay", "1.6.0"),
            ("@scope/tool@0.1.2", "@scope/tool", "0.1.2"),
            ("@a.b/c-d_e@10.20.30", "@a.b/c-d_e", "10.20.30"),
            ("pkg@1.2.3-beta.1", "pkg", "1.2.3-beta.1"),
            ("pkg@1.2.3-rc-2", "pkg", "1.2.3-rc-2"),
            ("7zip-bin@0.0.0", "7zip-bin", "0.0.0"),
        ] {
            let parsed = parse_spec(spec).unwrap_or_else(|e| panic!("{spec}: {e}"));
            assert_eq!(
                (parsed.package.as_str(), parsed.version.as_str()),
                (package, version)
            );
        }
    }

    #[test]
    fn loose_or_dangerous_specs_are_rejected() {
        for spec in [
            "",
            "cowsay",
            "cowsay@",
            "@1.0.0",
            "cowsay@latest",
            "cowsay@^1.2.3",
            "cowsay@~1.2.3",
            "cowsay@*",
            "cowsay@1.x",
            "cowsay@1.2",
            "cowsay@1.2.3.4",
            "cowsay@>=1.0.0",
            "cowsay@1.0.0 - 2.0.0",
            "cowsay@1.0.0||2.0.0",
            "cowsay@01.2.3",
            "cowsay@1.02.3",
            "cowsay@1.2.03",
            "Cowsay@1.2.3",
            "@scope/Tool@1.2.3",
            "cowsay@1.2.3+build",
            "cowsay@1.2.3-",
            "cowsay@1.2.3-a..b",
            "CowSay@1.0.0",
            "@Scope/x@1.0.0",
            "@scope@1.0.0",
            "@scope/@1.0.0",
            "a/b@1.0.0",
            ".hidden@1.0.0",
            "_x@1.0.0",
            "git+https://github.com/a/b.git",
            "github:a/b",
            "https://x.test/a.tgz",
            "http://x.test/a.tgz",
            "file:../pkg",
            "./pkg@1.0.0",
            "../pkg",
            "C:\\pkg",
            "/usr/lib/pkg",
            " cowsay@1.0.0",
            "cowsay@1.0.0 ",
            "cow say@1.0.0",
            "cowsay@1.0.0\n",
            "cowsay@1.0.0;rm",
            "cowsay@1.0.0&x",
            "cowsay@1.0.0|x",
            "cowsay@1.0.0>x",
            "a<b@1.0.0",
            "$x@1.0.0",
            "`x`@1.0.0",
            "'x'@1.0.0",
            "\"x\"@1.0.0",
            "(x)@1.0.0",
            "cowsay@1.0.0%x",
            "cowsay@１.2.3",
        ] {
            assert!(parse_spec(spec).is_err(), "{spec:?} should be rejected");
        }
    }

    /// 契约 §2.1 给出的前端正则原文；去掉命名分组、`[0-9]` 换回 `\d` 后必须与宿主规则逐字相同。
    const FRONTEND_PATTERN: &str = r"^(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*@(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$";

    #[test]
    fn host_rule_is_the_frontend_regex() {
        let normalized = NPX_SPEC_PATTERN
            .replace("(?P<package>", "")
            .replace(")@(?P<version>", "@")
            .replace(")?)$", ")?$")
            .replace("[1-9][0-9]*", r"[1-9]\d*");
        assert_eq!(normalized, FRONTEND_PATTERN);
    }

    #[test]
    fn invocation_puts_ignore_scripts_before_the_spec_only_when_asked() {
        assert_eq!(
            invocation("cowsay@1.6.0", true),
            "npx --yes --ignore-scripts cowsay@1.6.0"
        );
        assert_eq!(invocation("cowsay@1.6.0", false), "npx --yes cowsay@1.6.0");
    }

    #[test]
    fn npm_view_has_its_own_ten_second_budget() {
        assert_eq!(NPM_VIEW_TIMEOUT, std::time::Duration::from_secs(10));
    }

    #[tokio::test]
    async fn an_invalid_spec_is_an_error_without_running_anything() {
        let detection = detect("cowsay@latest", Path::new("unused")).await;
        assert_eq!(
            (detection.status, detection.path),
            (CliToolStatus::Error, None)
        );
    }
}
