//! SSH 远端注入的错误码、退出码与探测常量（错误码是跨进程契约：与 sidecar
//! `app/tools/secret_env_remote.py` 逐字一致）。

/// 主机还没经用户确认可以接收密钥；sidecar 据此弹主机授权卡。
pub const HOST_NOT_GRANTED: &str = "SECRET_ENV_REMOTE_HOST_NOT_GRANTED";
/// 命令里有变量不在该主机的白名单上（或不能送往远端），整条拒绝。
pub const NOT_ALLOWED: &str = "SECRET_ENV_REMOTE_NOT_ALLOWED";
/// 远端既不是 POSIX sh 也不是 Windows PowerShell，不降级成明文拼接。
pub const SHELL_UNSUPPORTED: &str = "SECRET_ENV_REMOTE_SHELL_UNSUPPORTED";

/// 错误消息里给 sidecar 解析的主机标识（`profile_id=<id>`）。
pub const PROFILE_ID_TAG: &str = "profile_id=";
/// 错误消息里给授权卡展示的连接目标（`host=<user@host:port>`）。
pub const HOST_TAG: &str = "host=";

/// 包装脚本读取 / 解码 / 校验密钥失败的退出码（与用户命令自己的退出码区分开）。
pub const WRAP_FAILED_EXIT: i32 = 125;
/// 进入远端工作目录失败的退出码（与 [`crate::remote::exec::wrap_with_cwd`] 一致）。
pub const CWD_FAILED_EXIT: i32 = 127;

/// `uname -s` 的这些前缀说明是 Windows（Git Bash / MSYS2 / Cygwin 的 uname 在 PATH 里），
/// OpenSSH 默认 shell 仍是 cmd / PowerShell，走 PowerShell 包装。
pub const WINDOWS_UNAME_PREFIXES: &[&str] = &["MINGW", "MSYS", "CYGWIN", "WINDOWS_NT"];
/// `uname -s` 探测失败时再探测 Windows PowerShell：只打印平台名，不涉及密钥。
/// 用双引号：cmd.exe 与 PowerShell 作为 OpenSSH 默认 shell 时都原样交给 powershell。
pub const POWERSHELL_PROBE_COMMAND: &str =
    "powershell -NoLogo -NoProfile -NonInteractive -Command \"[Environment]::OSVersion.Platform\"";
/// PowerShell 探测成功时 stdout 的首行。
pub const POWERSHELL_PROBE_EXPECT: &str = "Win32NT";
/// PowerShell 探测超时（秒）。
pub const POWERSHELL_PROBE_TIMEOUT_SECS: u64 = 5;

/// 只在远端拒绝的变量名：覆盖它们会改变包装脚本或远端 shell 的行为
/// （如 `BASH_ENV` 让 bash 把值当文件名去读、`SHELL` 被当成程序执行）。
/// 本机已拒绝的 `PATH` / `HOME` 等见 [`super::super::validate_name`]。
pub const REMOTE_RESERVED_NAMES: &[&str] = &[
    "IFS",
    "SHELL",
    "ENV",
    "BASH_ENV",
    "CDPATH",
    "PS1",
    "PS2",
    "PS4",
    "PWD",
    "OLDPWD",
    "OPTIND",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "DYLD_INSERT_LIBRARIES",
    "DYLD_LIBRARY_PATH",
];

/// 远端授权记录文件（与 `index.json` 同在 `{user_root}/secret_env/`）。
pub const HOSTS_FILE: &str = "remote_hosts.json";
pub const HOSTS_FILE_VERSION: u32 = 1;
/// 最多记录多少台主机的授权。
pub const MAX_HOSTS: usize = 64;
