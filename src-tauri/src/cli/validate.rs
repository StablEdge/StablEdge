//! 输入校验：名称、用途说明、密钥环境变量名、路径。不合规一律拒绝（不静默修正）。

use super::codes::{CliError, CliResult};
use super::constants::{NAME_EXTRA_CHARS, NAME_MAX_LEN, SECRET_ENV_NAMES_MAX, SUMMARY_MAX_CHARS};
use std::collections::HashSet;
use std::path::Path;

/// `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`
pub fn name(value: &str) -> CliResult<()> {
    let mut chars = value.chars();
    let valid = value.len() <= NAME_MAX_LEN
        && chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || NAME_EXTRA_CHARS.contains(&c));
    if valid {
        Ok(())
    } else {
        Err(CliError::invalid(format!(
            "CLI name `{value}` must match [A-Za-z0-9][A-Za-z0-9._-]* (max {NAME_MAX_LEN})"
        )))
    }
}

/// 去掉首尾空白；超长拒绝。
pub fn summary(value: &str) -> CliResult<String> {
    let trimmed = value.trim();
    if trimmed.chars().count() > SUMMARY_MAX_CHARS {
        return Err(CliError::invalid(format!(
            "CLI summary exceeds {SUMMARY_MAX_CHARS} characters"
        )));
    }
    Ok(trimmed.to_owned())
}

/// `^[A-Z_][A-Z0-9_]*$`，并沿用 `secret_env` 的长度与保留名规则；去重后保持原顺序。
pub fn secret_env_names(names: &[String]) -> CliResult<Vec<String>> {
    if names.len() > SECRET_ENV_NAMES_MAX {
        return Err(CliError::invalid(format!(
            "at most {SECRET_ENV_NAMES_MAX} secret env names per CLI"
        )));
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(names.len());
    for raw in names {
        crate::security::secret_env::validate_name(raw)
            .map_err(|error| CliError::invalid(error.to_string()))?;
        if seen.insert(raw.as_str()) {
            out.push(raw.clone());
        }
    }
    Ok(out)
}

/// 用户给的路径：去掉首尾空白，空串视为没给；给了就必须是绝对路径。
pub fn path(value: Option<&str>) -> CliResult<Option<String>> {
    let Some(trimmed) = value.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if !Path::new(trimmed).is_absolute() {
        return Err(CliError::invalid("CLI path must be absolute"));
    }
    Ok(Some(trimmed.to_owned()))
}

/// npx spec：空串视为没给；给了就必须过 [`super::npx::parse_spec`]（不去空白，空白即拒绝）。
pub fn npx_spec(value: Option<&str>) -> CliResult<Option<String>> {
    match value.filter(|v| !v.is_empty()) {
        Some(spec) => super::npx::parse_spec(spec).map(|_| Some(spec.to_owned())),
        None => Ok(None),
    }
}

/// 来源二选一：用户手填的 path 与 npx spec 同时给出即拒绝；返回校验后的 (path, npx_spec)。
pub fn source(
    path_value: Option<&str>,
    npx_value: Option<&str>,
) -> CliResult<(Option<String>, Option<String>)> {
    let (path, spec) = (path(path_value)?, npx_spec(npx_value)?);
    if path.is_some() && spec.is_some() {
        return Err(CliError::invalid(
            "CLI path and npx spec are mutually exclusive",
        ));
    }
    Ok((path, spec))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_follow_the_contract_pattern() {
        for ok in ["gh", "git", "7z", "aws-cli", "kubectl.exe", "a_b"] {
            assert!(name(ok).is_ok(), "{ok}");
        }
        let long = "a".repeat(NAME_MAX_LEN + 1);
        for bad in ["", "-gh", ".git", "g h", "gh;rm", "名字", long.as_str()] {
            assert!(name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn secret_env_names_are_validated_and_deduplicated() {
        let names = vec![
            "GH_TOKEN".to_owned(),
            "_X1".to_owned(),
            "GH_TOKEN".to_owned(),
        ];
        assert_eq!(
            secret_env_names(&names).expect("valid"),
            vec!["GH_TOKEN".to_owned(), "_X1".to_owned()]
        );
        for bad in ["gh_token", "1TOKEN", "GH-TOKEN", "PATH", ""] {
            assert!(secret_env_names(&[bad.to_owned()]).is_err(), "{bad}");
        }
        let too_many: Vec<String> = (0..=SECRET_ENV_NAMES_MAX)
            .map(|i| format!("K{i}"))
            .collect();
        assert!(secret_env_names(&too_many).is_err());
    }

    #[test]
    fn summary_and_path_rules() {
        assert_eq!(summary("  GitHub CLI  ").expect("ok"), "GitHub CLI");
        assert!(summary(&"x".repeat(SUMMARY_MAX_CHARS + 1)).is_err());
        assert_eq!(path(Some("  ")).expect("empty"), None);
        assert!(path(Some("relative/gh")).is_err());
    }

    #[test]
    fn path_and_npx_spec_are_mutually_exclusive() {
        let abs = if cfg!(windows) {
            "C:\\bin\\gh.exe"
        } else {
            "/usr/bin/gh"
        };
        assert!(source(Some(abs), Some("cowsay@1.6.0")).is_err());
        assert_eq!(
            source(Some(""), Some("cowsay@1.6.0")).expect("npx only"),
            (None, Some("cowsay@1.6.0".to_owned()))
        );
        assert_eq!(
            source(Some(abs), Some("")).expect("path only"),
            (Some(abs.to_owned()), None)
        );
        assert!(source(None, Some("cowsay@latest")).is_err());
        assert_eq!(npx_spec(None).expect("none"), None);
    }
}
