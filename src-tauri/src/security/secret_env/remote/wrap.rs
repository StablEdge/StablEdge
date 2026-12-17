//! 远端注入的包装：exec 请求里只有固定模板（不含值、变量名、目录和命令），
//! 变量、工作目录与用户命令一律经 stdin 按行送达，包装读完、解码、逐个校验名字并
//! 导出到本进程环境后，才 `exec` 用户命令。值因此不会出现在远端进程参数、临时文件
//! 或 shell 历史里，也不经 SSH `SetEnv` / `SendEnv`。
//!
//! stdin 协议（每行以 `\n` 结束，值与文本都是 UTF-8 的标准 base64）：
//!
//! ```text
//! NAME=<base64(value)>     × N
//! <空行>                    变量结束
//! <base64(远端工作目录)>
//! <base64(用户命令)>
//! ```
//!
//! - POSIX：`sh -c '<脚本>'`。脚本是单行、不含单引号与反斜杠，登录 shell 是
//!   bash / zsh / dash / fish / csh 时都原样交给 `sh`；解码靠内建 `printf` 加 `base64`
//!   从 stdin 读，值不进任何外部命令的参数。用户命令由 `$SHELL -c` 执行，与不带密钥的
//!   远端 oneshot 一致。
//! - Windows OpenSSH：`powershell -Command "iex (<base64 解码>)"`，默认 shell 是 cmd 或
//!   PowerShell 都只看到 base64 参数；用户命令由 `Invoke-Expression` 在 PowerShell 里执行。

use super::constants::{CWD_FAILED_EXIT, WRAP_FAILED_EXIT};
use crate::security::secret_env::SecretValue;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};

/// 远端用哪种包装。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteShell {
    Posix,
    PowerShell,
}

/// 模板里的退出码占位符，生成时替换为 [`WRAP_FAILED_EXIT`] / [`CWD_FAILED_EXIT`]。
const FAIL_SLOT: &str = "@WRAP_FAIL@";
const CWD_FAIL_SLOT: &str = "@CWD_FAIL@";

/// POSIX 包装脚本（`sh -c` 的参数，单行）。
/// `d` 先试 `--decode`（GNU / macOS），再试 `-d`（BusyBox）；旧版 macOS 的 `-d` 是调试开关，
/// 不能排第一。`$(… && printf x)` 再去掉 `x`，保住值末尾的换行。`printf` / `read` /
/// `export` 在 dash、bash、ash、ksh、zsh 的 sh 模式里都是内建，值只走管道与本进程环境；
/// 开头用 `command -v printf` 确认 printf 是内建（外部命令会打印路径），否则不读 stdin 直接退出。
/// 脚本里的局部变量都是小写，密钥变量名只能大写，互不覆盖。变量名用 `tr -d` 剔掉合法字符后必须为空：
/// 不用 `[!…]`，csh / tcsh 作登录 shell 时 `!` 可能触发历史替换。变量名不是机密，可以进 `tr` 的管道。
pub const POSIX_SCRIPT: &str = concat!(
    "f() { echo \"secret_env: $1\" >&2; exit @WRAP_FAIL@; }; ",
    "d() { printf %s \"$1\" | base64 --decode 2>/dev/null || printf %s \"$1\" | base64 -d 2>/dev/null; }; ",
    "case $(command -v printf) in printf) ;; *) f \"printf is not a shell builtin\";; esac; ",
    "ok=0; ",
    "while IFS= read -r l; do ",
    "case $l in \"\") ok=1; break;; esac; ",
    "n=${l%%=*}; b=${l#*=}; ",
    "case $n in \"\"|[0123456789]*) f \"invalid name\";; esac; ",
    "t=$(printf %s \"$n\" | tr -d ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_); ",
    "case $t in \"\") ;; *) f \"invalid name\";; esac; ",
    "v=$(d \"$b\" && printf x) || f \"base64 decode failed\"; v=${v%x}; ",
    "export \"$n=$v\"; ",
    "done; ",
    "case $ok in 1) ;; *) f \"stdin truncated\";; esac; ",
    "IFS= read -r w || f \"stdin truncated\"; IFS= read -r c || f \"stdin truncated\"; ",
    "w=$(d \"$w\" && printf x) || f \"base64 decode failed\"; w=${w%x}; ",
    "c=$(d \"$c\" && printf x) || f \"base64 decode failed\"; c=${c%x}; ",
    "cd \"$w\" || exit @CWD_FAIL@; ",
    "exec \"${SHELL:-/bin/sh}\" -c \"$c\"",
);

/// PowerShell 包装脚本（base64 后经 [`POWERSHELL_EXEC_TEMPLATE`] 送达）。
/// 退出码优先取原生命令的 `$LASTEXITCODE`，其次有新的 PowerShell 错误记 1。
pub const POWERSHELL_SCRIPT: &str = r#"$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function F([string]$m) { [Console]::Error.WriteLine("secret_env: $m"); exit @WRAP_FAIL@ }
function D([string]$b) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b)) }
$r = [Console]::In
$ok = $false
while ($null -ne ($l = $r.ReadLine())) {
  if ($l -eq '') { $ok = $true; break }
  $i = $l.IndexOf('=')
  if ($i -lt 1) { F 'invalid entry' }
  $n = $l.Substring(0, $i)
  if ($n -cnotmatch '^[A-Z_][A-Z0-9_]*$') { F 'invalid name' }
  try { $v = D $l.Substring($i + 1) } catch { F 'base64 decode failed' }
  [Environment]::SetEnvironmentVariable($n, $v, 'Process')
}
if (-not $ok) { F 'stdin truncated' }
$wl = $r.ReadLine(); $cl = $r.ReadLine()
if ($null -eq $wl -or $null -eq $cl) { F 'stdin truncated' }
try { $w = D $wl; $c = D $cl } catch { F 'base64 decode failed' }
Remove-Variable l, v -ErrorAction SilentlyContinue
try { Set-Location -LiteralPath $w } catch { [Console]::Error.WriteLine("$_"); exit @CWD_FAIL@ }
$ErrorActionPreference = 'Continue'
$global:LASTEXITCODE = 0
$e = $Error.Count
try { Invoke-Expression $c } catch { [Console]::Error.WriteLine("$_"); exit 1 }
if ($LASTEXITCODE) { exit $LASTEXITCODE }
if ($Error.Count -gt $e) { exit 1 }
exit 0
"#;

/// PowerShell 包装的 exec 形状：`{}` 处是 UTF-8 脚本的 base64。
/// 不用 `-EncodedCommand`：它让 stdin 重定向时的错误流变成 CLIXML，远端输出没法读。
/// 整串只含字母、数字、空格与 `-"()[]:.'+/=`，cmd.exe 与 PowerShell 作默认 shell 时都原样转交。
pub const POWERSHELL_EXEC_TEMPLATE: &str = "powershell -NoLogo -NoProfile -NonInteractive -Command \"iex ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{}')))\"";
/// [`POWERSHELL_EXEC_TEMPLATE`] 里的脚本占位。
const SCRIPT_SLOT: &str = "{}";

/// 一次远端注入执行的输入：exec 命令（不含任何机密或用户数据）与 stdin 字节。
/// `Debug` 不打印 stdin。
pub struct WrapPlan {
    pub exec: String,
    pub stdin: Vec<u8>,
}

impl std::fmt::Debug for WrapPlan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "WrapPlan({}, <{} stdin bytes>)",
            self.exec,
            self.stdin.len()
        )
    }
}

fn fill(template: &str) -> String {
    template
        .replace(FAIL_SLOT, &WRAP_FAILED_EXIT.to_string())
        .replace(CWD_FAIL_SLOT, &CWD_FAILED_EXIT.to_string())
}

/// 该 shell 的 exec 请求串。
pub fn exec_command(shell: RemoteShell) -> String {
    match shell {
        RemoteShell::Posix => format!("sh -c '{}'", fill(POSIX_SCRIPT)),
        RemoteShell::PowerShell => {
            let script = BASE64.encode(fill(POWERSHELL_SCRIPT).as_bytes());
            POWERSHELL_EXEC_TEMPLATE.replacen(SCRIPT_SLOT, &script, 1)
        }
    }
}

/// 按协议拼 stdin。调用方须已用 [`super::check_names`] 校验过全部变量名。
pub fn stdin_payload(secrets: &[SecretValue], cwd: &str, command: &str) -> Vec<u8> {
    let mut out = String::new();
    for secret in secrets {
        out.push_str(&secret.name);
        out.push('=');
        out.push_str(&BASE64.encode(secret.value.as_bytes()));
        out.push('\n');
    }
    out.push('\n');
    for text in [cwd, command] {
        out.push_str(&BASE64.encode(text.as_bytes()));
        out.push('\n');
    }
    out.into_bytes()
}

pub fn build(shell: RemoteShell, secrets: &[SecretValue], cwd: &str, command: &str) -> WrapPlan {
    WrapPlan {
        exec: exec_command(shell),
        stdin: stdin_payload(secrets, cwd, command),
    }
}
