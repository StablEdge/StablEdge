//! Connector 子进程的**启动形态**：可执行文件定位、环境裁剪与 stderr 处置。
//!
//! 从 `lifecycle.rs` 拆出来的原因是职责不同：那里管状态机与帧通道，这里只回答
//! "用哪个可执行文件、带什么环境、诊断输出往哪去"。
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{ChildStderr, Command};

use super::lifecycle::CHANNEL_CONNECTOR_START_FAILED;
use crate::sidecar::bin_names;

/// 打包后的连接器可执行文件名候选。
///
/// 与 `sidecar::binary::find_sidecar_path` 同口径：Tauri `externalBin` 把二进制放到
/// **主程序同目录**（不是 resource dir），并且可能保留平台三元组后缀，所以两种名字
/// 和 `binaries/` 子目录都要探一遍。只认 resource dir 会在生产环境直接找不到文件、
/// 退化去跑不存在的 dev 源码路径。名字组见 `sidecar::bin_names`（Linux 正式包新名字在前）。
fn connector_binary_names() -> Vec<&'static str> {
    bin_names::current_names(&bin_names::CONNECTOR)
        .into_iter()
        .flat_map(|names| [names.plain, names.triple])
        .collect()
}

pub(super) fn connector_command(resource_dir: &Path) -> Result<Command, &'static str> {
    let python_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("python");
    // `target/debug` 常常留着上一次打包产出的 connector 可执行文件，而它在
    // `connector_app` 改动的那一刻就过期了。dev 下必须让工作树源码优先，否则界面与
    // Host 是新代码、渠道适配器却是旧二进制，排查会指向完全错误的方向。
    #[cfg(debug_assertions)]
    if python_root.join("connector_app").join("main.py").is_file() {
        return Ok(python_connector_command(&python_root));
    }

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf));
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(dir) = exe_dir {
        roots.push(dir.join("binaries"));
        roots.push(dir);
    }
    roots.push(resource_dir.to_path_buf());
    for root in &roots {
        for name in connector_binary_names() {
            let candidate = root.join(name);
            if candidate.is_file() {
                return Ok(crate::process::no_window::tokio_command(candidate));
            }
        }
    }
    if !python_root.join("connector_app").join("main.py").is_file() {
        return Err(CHANNEL_CONNECTOR_START_FAILED);
    }
    Ok(python_connector_command(&python_root))
}

fn python_connector_command(python_root: &Path) -> Command {
    let mut command =
        crate::process::no_window::tokio_command(if cfg!(windows) { "python" } else { "python3" });
    command
        .current_dir(python_root)
        .arg("-u")
        .arg("-m")
        .arg("connector_app.main");
    command
}

/// 系统代理变量。账号没配 `proxy_url` 时连接器跟随系统代理，全清环境就等于把它们也清掉了；
/// 大小写两套都列，因为 macOS 上它们是不同的变量（Windows 上重复设置无害）。
const PROXY_ENV_KEYS: [&str; 8] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
];

pub(super) fn restrict_environment(command: &mut Command) {
    // Dev 下 Connector 由系统 Python 启动，只保留 Python 定位解释器与 user
    // site-packages 所需的路径变量（加上系统代理）；凭据与应用自身的环境变量仍然全部清掉。
    let passthrough = ["PATH", "SystemRoot", "APPDATA", "USERPROFILE", "HOME"]
        .into_iter()
        .chain(PROXY_ENV_KEYS)
        .filter_map(|key| std::env::var_os(key).map(|value| (key, value)))
        .collect::<Vec<_>>();
    command.env_clear();
    for (key, value) in passthrough {
        command.env(key, value);
    }
    // 帧流按 UTF-8 读。Python 默认用系统编码写 stdout，在中文 Windows 上就是 cp936：
    // 握手帧全是 ASCII 所以照常通过，第一条带中文的消息则会以 cp936 字节发出，读侧
    // 解不开。仓库里其它 spawn Python 的地方都设了这两个变量，这里因为 env 是全清后
    // 重建的而漏掉了。
    command.env("PYTHONUTF8", "1");
    command.env("PYTHONIOENCODING", "utf-8");
    // provider SDK 的 wire 级日志：只有它能区分"对面没推"和"推了但被我们丢了"。
    // 正式版不开——那些日志会带上消息正文。
    if cfg!(debug_assertions) {
        command.env("STABLEDGE_CONNECTOR_VERBOSE", "1");
    }
}

/// 正式版丢弃 Connector 的 stderr，dev 版保留。
///
/// provider SDK 会往 stderr 打自己的日志，正式版的宿主日志是用户可见的，不该混进
/// 第三方输出；但 dev 下没有它，"长连接没报错" 和 "消息根本没来" 在日志里长得
/// 完全一样，问题只能靠猜。
pub(super) fn stderr_stdio() -> Stdio {
    if cfg!(debug_assertions) {
        Stdio::piped()
    } else {
        Stdio::null()
    }
}

pub(super) async fn pump_stderr(stderr: ChildStderr) {
    // 有损解码：provider SDK 的日志编码不由我们决定，而按 UTF-8 严格读会在第一个坏
    // 字节处结束整个 pump——恰好在最需要日志的时候把日志停掉。
    let mut reader = BufReader::new(stderr);
    let mut buffer = Vec::new();
    while let Ok(read) = reader.read_until(b'\n', &mut buffer).await {
        if read == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&buffer);
        let line = line.trim_end();
        match connector_log_level(line) {
            tracing::Level::ERROR => tracing::error!("[connector] {line}"),
            tracing::Level::WARN => tracing::warn!("[connector] {line}"),
            tracing::Level::INFO => tracing::info!("[connector] {line}"),
            _ => tracing::debug!("[connector] {line}"),
        }
        buffer.clear();
    }
}

/// 按 Connector 给 SDK 日志加的 `[Provider] [LEVEL]` 前缀还原级别。
///
/// 没有可识别前缀的行（Python traceback、Connector 自己写的告警）一律按 WARN：
/// 它们没有声明级别，而且几乎都是出问题时才出现。
fn connector_log_level(line: &str) -> tracing::Level {
    let level = line
        .strip_prefix('[')
        .and_then(|rest| rest.split_once("] ["))
        .and_then(|(_, rest)| rest.split_once(']'))
        .map(|(level, _)| level);
    match level {
        Some("DEBUG") => tracing::Level::DEBUG,
        Some("INFO") => tracing::Level::INFO,
        Some("ERROR" | "CRITICAL") => tracing::Level::ERROR,
        _ => tracing::Level::WARN,
    }
}

#[cfg(test)]
mod tests {
    use super::{bin_names, connector_binary_names, connector_log_level};
    use tracing::Level;

    #[test]
    fn connector_names_keep_plain_before_triple_within_each_name_set() {
        let expected: Vec<&str> = bin_names::current_names(&bin_names::CONNECTOR)
            .into_iter()
            .flat_map(|names| [names.plain, names.triple])
            .collect();
        let names = connector_binary_names();
        assert_eq!(names, expected);
        assert!(!names.is_empty());
    }

    #[test]
    fn sdk_lines_keep_the_level_they_were_logged_at() {
        let level = |line| connector_log_level(line);
        assert_eq!(
            level("[Lark] [DEBUG] receive message [conn_id=1]"),
            Level::DEBUG
        );
        assert_eq!(level("[Lark] [INFO] connected to wss://x"), Level::INFO);
        assert_eq!(level("[Lark] [WARNING] slow"), Level::WARN);
        assert_eq!(level("[Lark] [ERROR] auth failed"), Level::ERROR);
        assert_eq!(level("[Lark] [CRITICAL] boom"), Level::ERROR);
    }

    #[test]
    fn lines_without_a_level_prefix_stay_warnings() {
        let level = |line| connector_log_level(line);
        assert_eq!(level("Traceback (most recent call last):"), Level::WARN);
        assert_eq!(
            level("[lark] dropped an event with an unexpected shape"),
            Level::WARN
        );
        assert_eq!(level(""), Level::WARN);
    }
}
