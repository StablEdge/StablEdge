use std::{path::Path, pin::Pin};
use tokio::io::{AsyncRead, AsyncWrite};

pub type PluginStdin = Pin<Box<dyn AsyncWrite + Send>>;
pub type PluginStdout = Pin<Box<dyn AsyncRead + Send>>;

/// Node 加载主模块前默认对入口路径做 realpath，会从盘符根开始逐级
/// lstat；AppContainer 对 `C:\` 无读取权限，直接 EPERM 崩溃。
const NODE_FLAG_PRESERVE_SYMLINKS_MAIN: &str = "--preserve-symlinks-main";
/// 只保留主模块还不够：ESM loader 对入口 `import` 的每个相对模块同样走
/// realpath（`--preserve-symlinks-main` 只覆盖 argv 入口），Worker 一旦拆成
/// 多文件就在第一条 `import` 处崩，宿主只看到 EOF。插件包内不允许符号链接，
/// 保留符号链接语义没有任何行为损失。
const NODE_FLAG_PRESERVE_SYMLINKS: &str = "--preserve-symlinks";
/// 打开 Node Permission Model（22.13+ 稳定）。文件与 Worker 线程放行——文件
/// 边界由 OS 沙箱负责，这里**只**为了把 `child_process` 关掉：AppContainer 内
/// `CreateProcessW` 不是失败而是永不返回（Job ActiveProcessLimit 也拦不住，卡在
/// 内核建进程之前），Node 的 `spawn`/`execSync` 会把整个事件循环冻死，Worker 从此
/// 不回任何帧（能力探测 `probe.report` 30s 超时的根因）。Permission Model 让
/// `child_process.*` 同步抛 `ERR_ACCESS_DENIED`，插件能捕获并按"沙箱拒绝"处理。
/// 原生 addon 与 WASI 不放行：插件包禁止携带 `node_modules`，本就没有落点。
const NODE_FLAG_PERMISSION: &str = "--permission";
const NODE_FLAG_ALLOW_FS_READ_ALL: &str = "--allow-fs-read=*";
const NODE_FLAG_ALLOW_FS_WRITE_ALL: &str = "--allow-fs-write=*";
const NODE_FLAG_ALLOW_WORKER: &str = "--allow-worker";
/// `--allow-worker` 会在 stderr 打一条 SecurityWarning；那是给终端用户看的提醒，
/// 进了 Worker stderr 尾部只会在崩溃诊断里制造噪音。
const NODE_FLAG_SILENCE_SECURITY_WARNING: &str = "--disable-warning=SecurityWarning";
/// 沙箱 Worker 的 Node 启动参数；顺序无关，全部在脚本路径之前。
pub(crate) const NODE_SANDBOX_FLAGS: &[&str] = &[
    NODE_FLAG_PRESERVE_SYMLINKS,
    NODE_FLAG_PRESERVE_SYMLINKS_MAIN,
    NODE_FLAG_PERMISSION,
    NODE_FLAG_ALLOW_FS_READ_ALL,
    NODE_FLAG_ALLOW_FS_WRITE_ALL,
    NODE_FLAG_ALLOW_WORKER,
    NODE_FLAG_SILENCE_SECURITY_WARNING,
];
const PYTHON_FLAG_ISOLATED: &str = "-I";
const PYTHON_FLAG_UNBUFFERED: &str = "-u";

pub struct SandboxedChild {
    pub stdin: Option<PluginStdin>,
    pub stdout: Option<PluginStdout>,
    pub stderr: Option<PluginStdout>,
    controller: PlatformController,
}

#[cfg(target_os = "windows")]
struct PlatformController {
    launched: Option<rappct::LaunchedIo>,
}

#[cfg(target_os = "macos")]
struct PlatformController {
    child: tokio::process::Child,
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
struct PlatformController;

impl SandboxedChild {
    /// 子进程是否已经退出（非阻塞）。
    ///
    /// 沙箱 Worker 曾对此恒返回 `false`：进程秒退后宿主仍把它当活的，
    /// 每次调用都往已关闭的管道里写，用户看到的是 `os error 232` 而不是
    /// 真正的崩溃原因，且永远不会触发重拉（能力探测报告 P0-1）。
    pub fn has_exited(&mut self) -> std::io::Result<bool> {
        #[cfg(target_os = "windows")]
        {
            match self.controller.launched.as_ref() {
                Some(launched) => windows::process_has_exited(launched.pid),
                None => Ok(true),
            }
        }
        #[cfg(target_os = "macos")]
        {
            self.controller
                .child
                .try_wait()
                .map(|status| status.is_some())
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            Ok(true)
        }
    }

    pub async fn terminate(&mut self) {
        #[cfg(target_os = "windows")]
        {
            // Dropping rappct's kill-on-close JobGuard terminates the complete process tree.
            self.controller.launched.take();
        }
        #[cfg(target_os = "macos")]
        {
            let _ = self.controller.child.start_kill();
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(super::constants::SHUTDOWN_TIMEOUT_SECS),
                self.controller.child.wait(),
            )
            .await;
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn spawn(
    entrypoint: &Path,
    python_executable: Option<&Path>,
    plugin_id: &str,
    data_dir: Option<&Path>,
    instance_id: &str,
    handshake_token: &str,
    memory_mb: u32,
    cpu_percent: u32,
) -> std::io::Result<SandboxedChild> {
    spawn_worker(
        entrypoint,
        python_executable,
        plugin_id,
        data_dir,
        instance_id,
        handshake_token,
        memory_mb,
        cpu_percent,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn spawn_worker(
    entrypoint: &Path,
    runtime_executable: Option<&Path>,
    plugin_id: &str,
    data_dir: Option<&Path>,
    instance_id: &str,
    handshake_token: &str,
    memory_mb: u32,
    cpu_percent: u32,
) -> std::io::Result<SandboxedChild> {
    #[cfg(target_os = "windows")]
    {
        spawn_windows(
            entrypoint,
            runtime_executable,
            plugin_id,
            data_dir,
            instance_id,
            handshake_token,
            memory_mb,
            cpu_percent,
        )
    }
    #[cfg(target_os = "macos")]
    {
        let _ = (plugin_id, memory_mb, cpu_percent);
        spawn_macos(
            entrypoint,
            runtime_executable,
            data_dir,
            instance_id,
            handshake_token,
        )
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (
            entrypoint,
            runtime_executable,
            plugin_id,
            data_dir,
            instance_id,
            handshake_token,
            memory_mb,
            cpu_percent,
        );
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "PLUGIN_PLATFORM_UNSUPPORTED",
        ))
    }
}

pub fn remove_platform_sandbox(plugin_id: &str) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        let name = format!("stabledge.plugin.{}", plugin_id.replace('.', "-"));
        rappct::AppContainerProfile::ensure(&name, plugin_id, Some(plugin_id))
            .map_err(io_other)?
            .delete()
            .map_err(io_other)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = plugin_id;
        Ok(())
    }
}

/// 沙箱 Worker 的占位能力名。
///
/// 能力集为空时 rappct 0.13.3 会把 `SECURITY_CAPABILITIES.Capabilities` 填成空
/// `Box<[_]>` 的悬垂指针（`CapabilityCount` 为 0 时该字段必须是 NULL），
/// `CreateProcessW` 直接返回 ERROR_INVALID_PARAMETER；rappct 取 `GetLastError`
/// 之前又调了一次 `std::env::var_os`，把错误码覆盖成 ERROR_ENVVAR_NOT_FOUND(203)，
/// 于是本机所有沙箱 Worker 都以“操作系统找不到已输入的环境选项”失败。
/// 挂一个能力即可绕开该分支：这个名字派生出的是 `S-1-15-3-1024-…` 自定义能力
/// SID，系统里没有任何 ACL 引用它，沙箱权限不因此放宽。
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use windows::{io_other, spawn_windows};

#[cfg(target_os = "macos")]
fn spawn_macos(
    entrypoint: &Path,
    python_executable: Option<&Path>,
    data_dir: Option<&Path>,
    instance_id: &str,
    handshake_token: &str,
) -> std::io::Result<SandboxedChild> {
    use std::os::unix::process::CommandExt;
    let (executable, args) = executable_and_args(entrypoint, python_executable)?;
    let mut command =
        macos_sandboxed_command(&executable, &args, entrypoint, python_executable, data_dir)?;
    command
        .arg("--stabledge-plugin")
        .env_clear()
        .env("STABLEDGE_PLUGIN_INSTANCE_ID", instance_id)
        .env("STABLEDGE_PLUGIN_HANDSHAKE_TOKEN", handshake_token);
    if let Some(data_dir) = data_dir {
        command.env("STABLEDGE_PLUGIN_DATA_DIR", data_dir);
    }
    command
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    command.as_std_mut().process_group(0);
    let mut child = command.spawn()?;
    Ok(SandboxedChild {
        stdin: child
            .stdin
            .take()
            .map(|value| Box::pin(value) as PluginStdin),
        stdout: child
            .stdout
            .take()
            .map(|value| Box::pin(value) as PluginStdout),
        stderr: child
            .stderr
            .take()
            .map(|value| Box::pin(value) as PluginStdout),
        controller: PlatformController { child },
    })
}

fn executable_and_args(
    entrypoint: &Path,
    runtime_executable: Option<&Path>,
) -> std::io::Result<(std::path::PathBuf, Vec<std::ffi::OsString>)> {
    if matches!(
        entrypoint.extension().and_then(|value| value.to_str()),
        Some("py" | "js" | "mjs")
    ) {
        let runtime = runtime_executable
            .ok_or_else(|| std::io::Error::other("bundled Worker runtime is unavailable"))?;
        let mut arguments = Vec::new();
        match entrypoint.extension().and_then(|value| value.to_str()) {
            Some("py") => arguments.extend([
                std::ffi::OsString::from(PYTHON_FLAG_ISOLATED),
                std::ffi::OsString::from(PYTHON_FLAG_UNBUFFERED),
            ]),
            Some("js" | "mjs") => {
                arguments.extend(NODE_SANDBOX_FLAGS.iter().map(std::ffi::OsString::from));
            }
            _ => {}
        }
        arguments.push(entrypoint.as_os_str().to_owned());
        Ok((runtime.to_path_buf(), arguments))
    } else {
        Ok((entrypoint.to_path_buf(), Vec::new()))
    }
}

#[cfg(target_os = "macos")]
fn macos_sandboxed_command(
    executable: &Path,
    arguments: &[std::ffi::OsString],
    entrypoint: &Path,
    python_executable: Option<&Path>,
    data_dir: Option<&Path>,
) -> std::io::Result<tokio::process::Command> {
    let sandbox_exec = Path::new("/usr/bin/sandbox-exec");
    if !sandbox_exec.is_file() {
        return Err(std::io::Error::other("macOS Seatbelt is unavailable"));
    }
    let package_root = entrypoint.parent().unwrap_or(entrypoint);
    let mut readable = vec![
        "/System".to_owned(),
        "/usr".to_owned(),
        "/Library".to_owned(),
        "/private/etc".to_owned(),
        package_root.to_string_lossy().into_owned(),
    ];
    if let Some(parent) = python_executable.and_then(Path::parent) {
        readable.push(parent.to_string_lossy().into_owned());
    }
    let rules = readable
        .into_iter()
        .map(|path| {
            format!(
                "(allow file-read* (subpath \"{}\"))",
                seatbelt_escape(&path)
            )
        })
        .collect::<Vec<_>>()
        .join("");
    let data_rules = data_dir.map_or_else(String::new, |path| {
        let path = seatbelt_escape(&path.to_string_lossy());
        format!("(allow file-read* (subpath \"{path}\"))(allow file-write* (subpath \"{path}\"))")
    });
    let profile = format!(
        "(version 1)(deny default)(allow process*)(allow sysctl-read){rules}\
         {data_rules}(allow file-read* (subpath \"/dev\"))\
         (allow file-write* (literal \"/dev/null\"))"
    );
    let mut command = crate::process::no_window::tokio_command(sandbox_exec);
    command
        .arg("-p")
        .arg(profile)
        .arg(executable)
        .args(arguments);
    Ok(command)
}

#[cfg(target_os = "macos")]
fn seatbelt_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}
