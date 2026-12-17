//! 启动时变量插值（§7.1）：`${NAME}`、`${NAME:-default}`、`${env:NAME}`、`${userHome}`、
//! `${workspaceFolder}`、`${workspaceFolderBasename}`、`${/}`、`${secret:NAME}`；裸 `$NAME` 按字面量。
//!
//! 本应用自身变量（`STABLEDGE_*`）一律当空值；项目共享配置里引用凭据模式的系统变量也展开为空
//! 并给出警告（§11.1，P1 没有项目共享配置，但规则先落在这里）。

use super::super::constants_text::{
    APP_ENV_PREFIX, VAR_CLOSE, VAR_DEFAULT_SEPARATOR, VAR_ENV_PREFIX, VAR_INPUT_PREFIX, VAR_OPEN,
    VAR_PATH_SEPARATOR, VAR_SECRET_PREFIX, VAR_USER_HOME, VAR_WORKSPACE_BASENAME,
    VAR_WORKSPACE_FOLDER,
};
use super::secret_like::is_credential_name;
use std::path::Path;

/// 插值时可用的外部来源；用 trait 方便测试注入。
pub trait VarSource {
    fn host_env(&self, name: &str) -> Option<String>;
    fn secret(&self, name: &str) -> Option<String>;
    fn user_home(&self) -> Option<String>;
    fn workspace_folder(&self) -> Option<&Path>;
    /// 配置是否来自项目共享文件（`.mcp.json`）；P1 恒为 false。
    fn project_shared(&self) -> bool {
        false
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Expanded {
    pub value: String,
    pub warnings: Vec<String>,
    /// 本次展开用到的密钥（名字, 值），供 stderr / 错误打码。
    pub secrets: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InterpolateError {
    Undefined(String),
    Unclosed,
    Unsupported(String),
    SecretMissing(String),
}

impl std::fmt::Display for InterpolateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Undefined(name) => write!(f, "variable `{name}` is not defined"),
            Self::Unclosed => write!(f, "unclosed `${{` in value"),
            Self::Unsupported(name) => write!(f, "variable `{name}` is not supported yet"),
            Self::SecretMissing(name) => write!(f, "secret `{name}` is not set"),
        }
    }
}

/// 展开一个值；任何未定义变量都失败（启动前在确认卡 / 日志里给出具体名字）。
pub fn expand(raw: &str, source: &dyn VarSource) -> Result<Expanded, InterpolateError> {
    let mut out = Expanded::default();
    let mut rest = raw;
    while let Some(start) = rest.find(VAR_OPEN) {
        out.value.push_str(&rest[..start]);
        let body_start = start + VAR_OPEN.len();
        let end = rest[body_start..]
            .find(VAR_CLOSE)
            .ok_or(InterpolateError::Unclosed)?;
        let body = &rest[body_start..body_start + end];
        let value = expand_one(body, source, &mut out)?;
        out.value.push_str(&value);
        rest = &rest[body_start + end + VAR_CLOSE.len_utf8()..];
    }
    out.value.push_str(rest);
    Ok(out)
}

fn expand_one(
    body: &str,
    source: &dyn VarSource,
    out: &mut Expanded,
) -> Result<String, InterpolateError> {
    if body == VAR_PATH_SEPARATOR {
        return Ok(std::path::MAIN_SEPARATOR.to_string());
    }
    if body == VAR_USER_HOME {
        return source
            .user_home()
            .ok_or_else(|| InterpolateError::Undefined(body.to_owned()));
    }
    if body == VAR_WORKSPACE_FOLDER || body == VAR_WORKSPACE_BASENAME {
        let folder = source
            .workspace_folder()
            .ok_or_else(|| InterpolateError::Undefined(body.to_owned()))?;
        let value = if body == VAR_WORKSPACE_FOLDER {
            folder.to_string_lossy().into_owned()
        } else {
            folder
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default()
        };
        return Ok(value);
    }
    if let Some(name) = body.strip_prefix(VAR_SECRET_PREFIX) {
        let value = source
            .secret(name)
            .ok_or_else(|| InterpolateError::SecretMissing(name.to_owned()))?;
        out.secrets.push((name.to_owned(), value.clone()));
        return Ok(value);
    }
    if body.starts_with(VAR_INPUT_PREFIX) {
        return Err(InterpolateError::Unsupported(body.to_owned()));
    }
    let body = body.strip_prefix(VAR_ENV_PREFIX).unwrap_or(body);
    let (name, default) = match body.split_once(VAR_DEFAULT_SEPARATOR) {
        Some((name, default)) => (name, Some(default)),
        None => (body, None),
    };
    if name.to_ascii_uppercase().starts_with(APP_ENV_PREFIX) {
        out.warnings.push(format!(
            "`{name}` belongs to StablEdge and expands to empty"
        ));
        return Ok(String::new());
    }
    if source.project_shared() && is_credential_name(name) {
        out.warnings.push(format!(
            "`{name}` looks like a credential and is not expanded for project-shared configs"
        ));
        return Ok(String::new());
    }
    match (source.host_env(name), default) {
        (Some(value), _) => Ok(value),
        (None, Some(default)) => Ok(default.to_owned()),
        (None, None) => Err(InterpolateError::Undefined(name.to_owned())),
    }
}

/// 列出值里引用的全部 `${secret:…}` 名字（不展开），供确认卡与 secret_status 用。
pub fn secret_refs(raw: &str) -> Vec<String> {
    let mut refs = Vec::new();
    let mut rest = raw;
    while let Some(start) = rest.find(VAR_OPEN) {
        let body_start = start + VAR_OPEN.len();
        let Some(end) = rest[body_start..].find(VAR_CLOSE) else {
            break;
        };
        if let Some(name) = rest[body_start..body_start + end].strip_prefix(VAR_SECRET_PREFIX) {
            refs.push(name.to_owned());
        }
        rest = &rest[body_start + end + VAR_CLOSE.len_utf8()..];
    }
    refs
}

/// 值是否完全由变量引用构成（`${…}` 开头且只有一个引用），导入时这类值不移入钥匙串。
pub fn is_reference(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.starts_with(VAR_OPEN)
        && trimmed.ends_with(VAR_CLOSE)
        && trimmed[VAR_OPEN.len()..].find(VAR_CLOSE) == Some(trimmed.len() - VAR_OPEN.len() - 1)
}

#[cfg(test)]
#[path = "interpolate_tests.rs"]
mod tests;
