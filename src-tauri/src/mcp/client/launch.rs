//! stdio 启动计划（§8.2）：变量插值、环境白名单、可执行文件定位、`.cmd` / `.bat` 入口改走
//! `cmd.exe /d /s /c`、工作目录。只产出计划，不启动进程；启动在 [`super::connection`]。

use super::super::codes::{McpError, McpResult, LOCAL_MCP_CONFIG_INVALID};
use super::super::config::fingerprint::{launch_fingerprint, ExecutableStamp};
use super::super::config::interpolate::{expand, is_reference, Expanded, VarSource};
use super::super::config::secret_like::is_credential_name;
use super::super::constants_launch::{
    CMD_ENV_COMSPEC, CMD_EXE, CMD_META_CHARS, CMD_UNSAFE_CHARS, DEFAULT_PATHEXT,
    ENV_ALLOWLIST_PLATFORM, ENV_PATH, ENV_PATHEXT, PATH_LIST_SEPARATOR, SHIM_EXTENSIONS,
};
use super::super::constants_text::{APP_ENV_PREFIX, ENV_ALLOWLIST, VAR_OPEN, WORK_DIR_SEGMENTS};
use super::super::types::McpServerDraft;
use super::search_path::SearchPath;
use crate::security::secret_env::SecretValue;
use std::path::{Path, PathBuf};

const ENV_FILE_COMMENT: char = '#';
const ENV_FILE_ASSIGN: char = '=';
const ENV_FILE_QUOTES: &[char] = &['"', '\''];

/// `SecretValue` 不实现 `PartialEq`（避免误比较密钥），所以这里只派生 Debug / Clone。
#[derive(Debug, Clone)]
pub struct LaunchPlan {
    /// 实际执行的程序（shim 时为 `cmd.exe`）。
    pub program: PathBuf,
    /// 定位到的原始可执行文件（确认卡与指纹用）。
    pub resolved: PathBuf,
    pub args: Vec<String>,
    /// shim 入口：整条命令行（已转义）作为 `cmd.exe` 的 raw 参数。
    pub cmd_line: Option<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    /// 本次展开用到的密钥值，stderr / 错误打码用。
    pub secrets: Vec<SecretValue>,
    pub warnings: Vec<String>,
}

fn invalid(message: impl Into<String>) -> McpError {
    McpError::new(LOCAL_MCP_CONFIG_INVALID, message)
}

fn expand_into(raw: &str, source: &dyn VarSource, plan: &mut LaunchPlan) -> McpResult<String> {
    let Expanded {
        value,
        warnings,
        secrets,
    } = expand(raw, source).map_err(|e| invalid(e.to_string()))?;
    plan.warnings.extend(warnings);
    plan.secrets.extend(
        secrets
            .into_iter()
            .map(|(name, value)| SecretValue { name, value }),
    );
    Ok(value)
}

/// 宿主环境里允许传给子进程的变量（大小写不敏感），`STABLEDGE_*` 一律排除。
pub fn inherited_env(host: impl Iterator<Item = (String, String)>) -> Vec<(String, String)> {
    host.filter(|(key, _)| {
        !key.to_ascii_uppercase().starts_with(APP_ENV_PREFIX)
            && ENV_ALLOWLIST
                .iter()
                .chain(ENV_ALLOWLIST_PLATFORM)
                .any(|allowed| allowed.eq_ignore_ascii_case(key))
    })
    .collect()
}

/// `KEY=VALUE` 行；`#` 注释、空行跳过，值两侧成对引号去掉。
pub fn parse_env_file(text: &str) -> Vec<(String, String)> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with(ENV_FILE_COMMENT))
        .filter_map(|line| line.split_once(ENV_FILE_ASSIGN))
        .map(|(key, value)| {
            let value = value.trim();
            let unquoted = ENV_FILE_QUOTES
                .iter()
                .find_map(|q| value.strip_prefix(*q).and_then(|v| v.strip_suffix(*q)))
                .unwrap_or(value);
            (key.trim().to_owned(), unquoted.to_owned())
        })
        .filter(|(key, _)| !key.is_empty())
        .collect()
}

fn env_lookup<'a>(env: &'a [(String, String)], name: &str) -> Option<&'a str> {
    env.iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

/// 按 PATH / PATHEXT 定位可执行文件；带路径的命令直接检查存在性。
pub fn resolve_executable(
    command: &str,
    path_var: Option<&str>,
    pathext: Option<&str>,
) -> Option<PathBuf> {
    let candidate = Path::new(command);
    let exts: Vec<String> = pathext
        .unwrap_or(DEFAULT_PATHEXT)
        .split(PATH_LIST_SEPARATOR)
        .filter(|e| !e.is_empty())
        .map(str::to_owned)
        .collect();
    let try_path = |base: &Path| -> Option<PathBuf> {
        if base.extension().is_some() && base.is_file() {
            return Some(base.to_path_buf());
        }
        if cfg!(windows) {
            exts.iter()
                .map(|ext| PathBuf::from(format!("{}{ext}", base.display())))
                .find(|p| p.is_file())
        } else {
            base.is_file().then(|| base.to_path_buf())
        }
    };
    if candidate.is_absolute() || command.contains(['/', '\\']) {
        return try_path(candidate);
    }
    path_var?
        .split(PATH_LIST_SEPARATOR)
        .filter(|dir| !dir.trim().is_empty())
        .find_map(|dir| try_path(&Path::new(dir.trim()).join(command)))
}

fn is_shim(path: &Path) -> bool {
    cfg!(windows)
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| SHIM_EXTENSIONS.iter().any(|s| s.eq_ignore_ascii_case(ext)))
}

/// cmd 命令行转义：含无法安全转义的字符就拒绝；含元字符 / 空白 / 空串时整体加引号。
pub fn cmd_quote(arg: &str) -> McpResult<String> {
    if arg.contains(CMD_UNSAFE_CHARS) {
        return Err(invalid(
            "argument contains characters that cannot be passed through cmd.exe safely",
        ));
    }
    if arg.is_empty() || arg.contains(CMD_META_CHARS) {
        Ok(format!("\"{arg}\""))
    } else {
        Ok(arg.to_owned())
    }
}

/// 账号级默认工作目录 `<user_root>/mcp/work/<server_id>`。
pub fn default_work_dir(user_root: &Path, server_id: &str) -> PathBuf {
    WORK_DIR_SEGMENTS
        .iter()
        .fold(user_root.to_path_buf(), |dir, seg| dir.join(seg))
        .join(server_id)
}

/// 启动指纹：原始命令不含变量时按 MCP 搜索环境（宿主 PATH + 随包运行时，见 [`SearchPath`]）
/// 定位可执行文件并计入其元数据。
pub fn fingerprint_for(draft: &McpServerDraft, search: &SearchPath) -> String {
    let resolved = draft
        .command
        .as_deref()
        .filter(|cmd| !cmd.contains(VAR_OPEN))
        .and_then(|cmd| search.resolve(cmd));
    fingerprint_with(draft, resolved.as_deref())
}

/// 同 [`fingerprint_for`]，可执行文件由调用方按同样规则解析好传入：确认卡已经解析过一次命令，
/// 不必为指纹再扫一遍 PATH。`resolved` 必须与 `fingerprint_for` 的解析口径一致。
pub fn fingerprint_with(draft: &McpServerDraft, resolved: Option<&Path>) -> String {
    let stamp = resolved.map(ExecutableStamp::of);
    launch_fingerprint(draft, stamp.as_ref())
}

pub struct PlanInput<'a> {
    pub draft: &'a McpServerDraft,
    pub source: &'a dyn VarSource,
    /// 宿主环境；PATH 应已换成 MCP 搜索 PATH（[`SearchPath::child_env`]），命令按它定位、子进程也用它。
    pub host_env: Vec<(String, String)>,
    /// 未配置 cwd 时用：项目级服务器为项目根，账号级为默认工作目录。
    pub default_cwd: PathBuf,
}

pub fn plan(input: PlanInput<'_>) -> McpResult<LaunchPlan> {
    let draft = input.draft;
    let mut plan = LaunchPlan {
        program: PathBuf::new(),
        resolved: PathBuf::new(),
        args: Vec::new(),
        cmd_line: None,
        cwd: input.default_cwd,
        env: inherited_env(input.host_env.into_iter()),
        secrets: Vec::new(),
        warnings: Vec::new(),
    };
    let command = expand_into(
        draft.command.as_deref().unwrap_or_default(),
        input.source,
        &mut plan,
    )?;
    for arg in &draft.args {
        let value = expand_into(arg, input.source, &mut plan)?;
        plan.args.push(value);
    }
    if let Some(cwd) = draft.cwd.as_deref().filter(|c| !c.trim().is_empty()) {
        plan.cwd = PathBuf::from(expand_into(cwd, input.source, &mut plan)?);
    }
    let mut extra: Vec<(String, String)> = Vec::new();
    if let Some(file) = draft.env_file.as_deref().filter(|f| !f.trim().is_empty()) {
        let path = expand_into(file, input.source, &mut plan)?;
        let text = std::fs::read_to_string(&path)
            .map_err(|e| invalid(format!("envFile unreadable: {e}")))?;
        for (key, value) in parse_env_file(&text) {
            if is_credential_name(&key) {
                plan.secrets.push(SecretValue {
                    name: key.clone(),
                    value: value.clone(),
                });
            }
            extra.push((key, value));
        }
    }
    for (key, raw) in &draft.env {
        let value = expand_into(raw, input.source, &mut plan)?;
        if is_credential_name(key) && !is_reference(raw) {
            plan.secrets.push(SecretValue {
                name: key.clone(),
                value: value.clone(),
            });
        }
        extra.push((key.clone(), value));
    }
    for (key, value) in extra {
        if key.to_ascii_uppercase().starts_with(APP_ENV_PREFIX) {
            plan.warnings
                .push(format!("`{key}` belongs to StablEdge and is not passed"));
            continue;
        }
        plan.env
            .retain(|(existing, _)| !existing.eq_ignore_ascii_case(&key));
        plan.env.push((key, value));
    }
    let resolved = resolve_executable(
        &command,
        env_lookup(&plan.env, ENV_PATH),
        env_lookup(&plan.env, ENV_PATHEXT),
    )
    .ok_or_else(|| invalid(format!("command `{command}` was not found on PATH")))?;
    if is_shim(&resolved) {
        let mut line = cmd_quote(&resolved.to_string_lossy())?;
        for arg in &plan.args {
            line.push(' ');
            line.push_str(&cmd_quote(arg)?);
        }
        plan.cmd_line = Some(line);
        plan.program = PathBuf::from(env_lookup(&plan.env, CMD_ENV_COMSPEC).unwrap_or(CMD_EXE));
    } else {
        plan.program = resolved.clone();
    }
    plan.resolved = resolved;
    Ok(plan)
}

/// 由计划构造 tokio Command：清空环境后只放计划内变量、不弹窗口。
pub fn command(plan: &LaunchPlan) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(&plan.program);
    cmd.env_clear();
    cmd.envs(plan.env.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    cmd.current_dir(&plan.cwd);
    match &plan.cmd_line {
        #[cfg(windows)]
        Some(line) => {
            use super::super::constants_launch::CMD_SWITCHES;
            use std::os::windows::process::CommandExt;
            cmd.as_std_mut()
                .raw_arg(format!(r#"{CMD_SWITCHES} "{line}""#));
        }
        #[cfg(not(windows))]
        Some(_) => {}
        None => {
            cmd.args(&plan.args);
        }
    }
    crate::process::no_window::apply_tokio(&mut cmd);
    cmd.kill_on_drop(true);
    cmd
}

#[cfg(test)]
#[path = "launch_tests.rs"]
mod tests;
