use super::error::SkillScriptError;
use crate::security::sandbox::network_proxy::NetworkProxy;
use crate::security::sandbox::{LeaseUnavailable, NetworkPolicy, RuntimeKind, SandboxCommand};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

const SHEBANG_MAX_BYTES: usize = 256;

// 代理环境变量只在 `attach_network` 这一处注入，三个平台共用。
const ENV_HTTP_PROXY: &str = "HTTP_PROXY";
const ENV_HTTPS_PROXY: &str = "HTTPS_PROXY";
const ENV_NO_PROXY: &str = "NO_PROXY";
/// 内置 Node 22 的 fetch / http / https 只有设了它才读代理变量。
const ENV_NODE_USE_ENV_PROXY: &str = "NODE_USE_ENV_PROXY";
/// 本机请求直连，不进代理。
const NO_PROXY_LOOPBACK: &str = "localhost,127.0.0.1,::1";
const NODE_USE_ENV_PROXY_ON: &str = "1";

pub struct RuntimeCommand {
    pub command: SandboxCommand,
    pub kind: RuntimeKind,
    pub runtime_root: PathBuf,
    pub executable_roots: Vec<PathBuf>,
}

pub fn resolve_command(
    resource_dir: &Path,
    script: &Path,
    argv: &[String],
    cwd: &Path,
    temp: &Path,
) -> Result<RuntimeCommand, SkillScriptError> {
    let kind = runtime_kind(script)?;
    let (program, mut args, runtime_root) = match kind {
        RuntimeKind::Python => {
            let program = crate::runtime_bin::python_exe(resource_dir);
            let root = program
                .parent()
                .ok_or(SkillScriptError::UnsupportedRuntime)?
                .to_path_buf();
            (
                program,
                vec![
                    OsString::from("-I"),
                    OsString::from("-X"),
                    OsString::from("utf8"),
                    OsString::from("-u"),
                ],
                root,
            )
        }
        RuntimeKind::Node => {
            let program = crate::runtime_bin::node_exe(resource_dir);
            let root = program
                .parent()
                .ok_or(SkillScriptError::UnsupportedRuntime)?
                .to_path_buf();
            (
                program,
                vec![OsString::from("--preserve-symlinks-main")],
                root,
            )
        }
        RuntimeKind::TypeScript => {
            let program = crate::runtime_bin::node_exe(resource_dir);
            let entry = crate::runtime_bin::resolve_tsx_entry(resource_dir);
            let root = entry
                .ancestors()
                .nth(4)
                .ok_or(SkillScriptError::UnsupportedRuntime)?
                .to_path_buf();
            (program, vec![entry.into_os_string()], root)
        }
        RuntimeKind::Bash => {
            let program =
                crate::runtime_bin::bash_exe().ok_or(SkillScriptError::BashRuntimeNotFound)?;
            let root = if cfg!(target_os = "windows") {
                program.parent().and_then(Path::parent)
            } else {
                program.parent()
            }
            .ok_or(SkillScriptError::BashRuntimeNotFound)?
            .to_path_buf();
            (
                program,
                vec![OsString::from("--noprofile"), OsString::from("--norc")],
                root,
            )
        }
        RuntimeKind::Native => return Err(SkillScriptError::UnsupportedRuntime),
    };
    if !program.is_file() {
        return Err(SkillScriptError::UnsupportedRuntime);
    }
    if kind == RuntimeKind::TypeScript
        && !crate::runtime_bin::resolve_tsx_entry(resource_dir).is_file()
    {
        return Err(SkillScriptError::UnsupportedRuntime);
    }
    args.push(script_argument(kind, script));
    args.extend(argv.iter().map(OsString::from));
    let runtime_path = if kind == RuntimeKind::Bash && cfg!(target_os = "windows") {
        std::env::join_paths([
            runtime_root.join("bin"),
            runtime_root.join("usr").join("bin"),
            runtime_root.join("mingw64").join("bin"),
        ])
        .map_err(|_| SkillScriptError::UnsupportedRuntime)?
    } else {
        runtime_root.as_os_str().to_owned()
    };
    let mut env = vec![
        (OsString::from("HOME"), temp.as_os_str().to_owned()),
        (OsString::from("TMP"), temp.as_os_str().to_owned()),
        (OsString::from("TEMP"), temp.as_os_str().to_owned()),
        (OsString::from("PATH"), runtime_path),
        (OsString::from("PYTHONUTF8"), OsString::from("1")),
        (OsString::from("PYTHONIOENCODING"), OsString::from("utf-8")),
        (OsString::from("PYTHONNOUSERSITE"), OsString::from("1")),
    ];
    if kind == RuntimeKind::Python {
        env.push((
            OsString::from("PYTHONHOME"),
            runtime_root.as_os_str().to_owned(),
        ));
    }
    if kind == RuntimeKind::Bash && cfg!(target_os = "windows") {
        env.extend([
            (OsString::from("MSYS2_ARG_CONV_EXCL"), OsString::from("*")),
            (OsString::from("MSYS_NO_PATHCONV"), OsString::from("1")),
        ]);
    }
    let mut executable_roots = vec![runtime_root.clone()];
    if kind == RuntimeKind::Bash && cfg!(target_os = "macos") {
        executable_roots.push(PathBuf::from("/usr/bin"));
    }
    Ok(RuntimeCommand {
        command: SandboxCommand {
            program,
            args,
            cwd: cwd.to_path_buf(),
            env,
        },
        kind,
        runtime_root,
        executable_roots,
    })
}

/// 每次调用都启动本次专用的 CONNECT 代理并把代理环境变量写进命令，不再按声明决定断不断网。
/// `network_hosts` 只影响拿不到 WFP lease 时的处理（见 [`LeaseUnavailable`]）。
/// 返回的代理必须由调用方持有到脚本结束：drop 即关闭监听，脚本的连接会被切断。
pub(super) async fn attach_network(
    command: &mut SandboxCommand,
    network_hosts: &[String],
) -> Result<(NetworkProxy, NetworkPolicy), SkillScriptError> {
    let proxy = NetworkProxy::start()
        .await
        .map_err(|_| SkillScriptError::SandboxUnavailable)?;
    let proxy_url = proxy.proxy_url();
    command.env.extend([
        (ENV_HTTP_PROXY.into(), proxy_url.clone().into()),
        (ENV_HTTPS_PROXY.into(), proxy_url.into()),
        (ENV_NO_PROXY.into(), NO_PROXY_LOOPBACK.into()),
        (ENV_NODE_USE_ENV_PROXY.into(), NODE_USE_ENV_PROXY_ON.into()),
    ]);
    let on_lease_unavailable = if network_hosts.is_empty() {
        LeaseUnavailable::RunOffline
    } else {
        LeaseUnavailable::Fail
    };
    let network = NetworkPolicy::HttpsProxyAllowlist {
        proxy_port: proxy.port(),
        proxy_token: proxy.token().to_owned(),
        on_lease_unavailable,
    };
    Ok((proxy, network))
}

fn script_argument(kind: RuntimeKind, script: &Path) -> OsString {
    if kind != RuntimeKind::Bash || !cfg!(target_os = "windows") {
        return script.as_os_str().to_owned();
    }
    let plain = crate::runtime_bin::strip_verbatim_prefix(script.to_path_buf());
    let value = plain.to_string_lossy().replace('\\', "/");
    if value.len() >= 3 && value.as_bytes()[1] == b':' {
        let drive = value[..1].to_ascii_lowercase();
        OsString::from(format!("/{drive}/{}", &value[3..]))
    } else {
        OsString::from(value)
    }
}

fn runtime_kind(script: &Path) -> Result<RuntimeKind, SkillScriptError> {
    match script
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("py") => Ok(RuntimeKind::Python),
        Some("js" | "mjs" | "cjs") => Ok(RuntimeKind::Node),
        Some("ts" | "mts" | "cts") => Ok(RuntimeKind::TypeScript),
        Some("sh" | "bash") => Ok(RuntimeKind::Bash),
        Some(_) => Err(SkillScriptError::UnsupportedRuntime),
        None => runtime_from_shebang(script),
    }
}

fn runtime_from_shebang(script: &Path) -> Result<RuntimeKind, SkillScriptError> {
    let bytes = std::fs::read(script).map_err(|_| SkillScriptError::PathInvalid)?;
    let first_line = bytes
        .get(..bytes.len().min(SHEBANG_MAX_BYTES))
        .and_then(|value| std::str::from_utf8(value).ok())
        .and_then(|value| value.lines().next())
        .unwrap_or_default();
    let words = first_line
        .strip_prefix("#!")
        .map(str::split_whitespace)
        .map(Iterator::collect::<Vec<_>>)
        .unwrap_or_default();
    let interpreter = match words.as_slice() {
        ["/usr/bin/env", value] => *value,
        [value] => Path::new(value)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default(),
        _ => return Err(SkillScriptError::UnsupportedRuntime),
    };
    match interpreter {
        "python" | "python3" => Ok(RuntimeKind::Python),
        "node" => Ok(RuntimeKind::Node),
        "bash" | "sh" => Ok(RuntimeKind::Bash),
        _ => Err(SkillScriptError::UnsupportedRuntime),
    }
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;
