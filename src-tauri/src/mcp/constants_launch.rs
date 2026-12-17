//! 本地 MCP 启动与确认卡相关的字符串常量：shim 解析、cmd 转义、危险模式（§8.2、§10.2）。

/// Windows 下需要经 `cmd.exe /d /s /c` 启动的脚本入口扩展名（小写，不含点）。
pub const SHIM_EXTENSIONS: &[&str] = &["cmd", "bat"];
pub const CMD_EXE: &str = "cmd.exe";
pub const CMD_ENV_COMSPEC: &str = "COMSPEC";
pub const CMD_SWITCHES: &str = "/d /s /c";
/// 在 cmd 命令行里会被解释的字符：参数里出现就拒绝启动（无法安全转义）。
pub const CMD_UNSAFE_CHARS: &[char] = &['"', '%', '!', '\r', '\n', '\0'];
/// cmd 元字符：参数含这些字符时整体加引号，避免被当成管道 / 重定向。
pub const CMD_META_CHARS: &[char] = &[' ', '\t', '&', '|', '<', '>', '^', '(', ')', ',', ';', '='];
pub const ENV_PATH: &str = "PATH";
pub const ENV_PATHEXT: &str = "PATHEXT";
pub const DEFAULT_PATHEXT: &str = ".COM;.EXE;.BAT;.CMD";
#[cfg(windows)]
pub const PATH_LIST_SEPARATOR: char = ';';
#[cfg(not(windows))]
pub const PATH_LIST_SEPARATOR: char = ':';

/// 放行名单里只在本平台才有的那一段，接在 [`super::constants_text::ENV_ALLOWLIST`] 后面查。
/// Linux：语言环境（缺了它子进程按 ASCII 读写）、临时目录、登录身份、XDG 目录，
/// 以及图形会话地址（服务要打开浏览器或弹窗时用）。
#[cfg(target_os = "linux")]
pub const ENV_ALLOWLIST_PLATFORM: &[&str] = &[
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "USER",
    "LOGNAME",
    "SHELL",
    "XDG_RUNTIME_DIR",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_DATA_HOME",
    "WAYLAND_DISPLAY",
    "DISPLAY",
    "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS",
];
#[cfg(not(target_os = "linux"))]
pub const ENV_ALLOWLIST_PLATFORM: &[&str] = &[];

/// 危险模式（§10.2）：小写后按子串匹配完整命令行。
pub const DANGER_SUBSTRINGS: &[(&str, &str)] = &[
    ("-encodedcommand", "powershell_encoded"),
    ("invoke-expression", "invoke_expression"),
    ("invoke-webrequest", "invoke_webrequest"),
    ("rm -rf", "recursive_delete"),
    ("rm -fr", "recursive_delete"),
    ("del /s", "recursive_delete"),
    ("rd /s", "recursive_delete"),
    ("reg add", "registry_write"),
];
/// 危险模式：按整词（参数或空白分隔的词）匹配，避免 `index` 命中 `iex`。
pub const DANGER_TOKENS: &[(&str, &str)] = &[
    ("-enc", "powershell_encoded"),
    ("-e", "powershell_encoded"),
    ("iex", "invoke_expression"),
    ("runas", "elevation"),
];
/// `-e` 只有出现在 PowerShell 命令里才算编码命令。
pub const POWERSHELL_NAMES: &[&str] = &["powershell", "powershell.exe", "pwsh", "pwsh.exe"];
pub const DANGER_SHORT_ENC_FLAG: &str = "-e";
/// `curl … | sh` 类管道下载执行。
pub const DANGER_DOWNLOADERS: &[&str] = &["curl", "wget", "iwr"];
pub const DANGER_SHELLS: &[&str] = &["sh", "bash", "iex", "powershell", "pwsh", "cmd"];
pub const DANGER_PIPE: char = '|';
pub const DANGER_PIPE_DOWNLOAD: &str = "pipe_download_exec";
pub const DANGER_TEMP_EXECUTABLE: &str = "temp_or_download_executable";
pub const DANGER_NPX_UNPINNED: &str = "npx_unpinned";
pub const DOWNLOADS_DIR_NAME: &str = "downloads";
pub const ENV_TEMP: &str = "TEMP";
pub const ENV_TMP: &str = "TMP";
pub const NPX_COMMANDS: &[&str] = &["npx", "npx.cmd"];
/// npx 的这些参数后跟一个值，不是包名。
pub const NPX_VALUE_FLAGS: &[&str] = &["-p", "--package", "-c", "--call"];
/// 包名里的版本分隔符；作用域包 `@scope/pkg@1.0` 第一位的 `@` 不算。
pub const NPM_VERSION_SEPARATOR: char = '@';
pub const NPM_LATEST_TAG: &str = "latest";
