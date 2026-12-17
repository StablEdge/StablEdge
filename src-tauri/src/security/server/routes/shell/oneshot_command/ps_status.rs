//! PowerShell oneshot 的状态旁路文件：取回被「最后一条说了算」和裸 `exit` 吞掉的原生退出码。
//!
//! 收尾脚本（[`super::ps_exit`]）只能管「脚本跑到结尾」的情况；用户命令里写了不带码的 `exit`
//! 时收尾不执行，powershell.exe 记 0，此前 `cmd /c exit 3` 之类的失败彻底看不见（例 2）。
//! `cmd /c exit 3; Write-Output ok` 则是收尾跑了、最后一条成功，按设计记 0，同样看不见 3。
//!
//! 做法：宿主每次建一个临时文件，经环境变量 [`STATUS_ENV`] 把路径交给脚本。
//! - 收尾脚本在读完 `$?` 后把 `$?` 与 `$LASTEXITCODE` 写进去（两行）；
//! - 前导里订阅 `PowerShell.Exiting`：收尾没跑（裸 `exit` / `exit N` / 终止错误）时，进程退出前
//!   写入「空行 + `$LASTEXITCODE`」。用 `$ExecutionContext.Events.SubscribeEvent` 而不是
//!   `Register-EngineEvent`：后者要加载模块，PS 5.1 实测每条命令多约 400 ms。
//!   最近一条错误是 cd 的 `ActionPreferenceStopException` 时（即本行被 cd 失败停下，见
//!   `process::powershell_utf8::POWERSHELL_CD_GUARD`），再写第三行 [`CD_STOPPED_TEXT`]。终止错误结束
//!   `-Command` 时这个事件照样触发（PS 5.1 实测）。
//!
//! 为什么不写 stdout / stderr：执行期实时输出（`live_id`）在宿主拿到完整输出之前就推给了卡片，
//! 旁路行剥不干净。文件不进任何输出。判定在 [`crate::terminal::outcome::annotate::powershell_status`]，
//! 退出码本身一律不改。

use crate::terminal::outcome::annotate::PsExitStatus;

/// 传给 PowerShell 的状态文件路径环境变量。收尾脚本是 `concat!` 字面量，
/// 那边写死同名，由单测锁成一致。
pub(crate) const STATUS_ENV: &str = "STABLEDGE_PS_STATUS";

/// 前导里注册的退出事件：收尾脚本没跑（`$__stabledgeOk` 未赋值）时写「空行 + 原生码」。
/// 放在用户命令之前；用户命令有解析错误时整段都不执行，文件保持为空。
pub(super) const POWERSHELL_EXITING_HOOK: &str = concat!(
    "$null = $ExecutionContext.Events.SubscribeEvent($null, 'PowerShell.Exiting', ",
    "'PowerShell.Exiting', $null, { Set-StrictMode -Off; ",
    "if ($null -eq $global:__stabledgeOk -and $env:STABLEDGE_PS_STATUS) { ",
    "$__stabledgeCd = ''; ",
    "if ($global:Error.Count -gt 0 -and $global:Error[0] -is [System.Management.Automation.ActionPreferenceStopException] ",
    "-and [string]$global:Error[0].ErrorRecord.FullyQualifiedErrorId ",
    "-match ',Microsoft\\.PowerShell\\.Commands\\.(Set|Push)LocationCommand$') { $__stabledgeCd = 'cd' }; ",
    "try { [IO.File]::WriteAllLines($env:STABLEDGE_PS_STATUS, ",
    "[string[]]@('', $global:LASTEXITCODE, $__stabledgeCd)) } catch { } } }, $false, $false)",
);

/// 状态文件第三行：本行被 Agent 的 cd 失败停下。与上面脚本里的字面量一致，由单测锁住。
const CD_STOPPED_TEXT: &str = "cd";

const UTF8_BOM: char = '\u{feff}';
const TRUE_TEXT: &str = "True";
const FALSE_TEXT: &str = "False";

/// 一次 PowerShell oneshot 的状态文件；drop 时删除。
pub(crate) struct StatusFile {
    path: tempfile::TempPath,
}

impl StatusFile {
    /// 建不出临时文件时返回 None：脚本里的写入看到没有环境变量就什么都不做，退回旧行为。
    /// 只留路径、不持有句柄：.NET 写文件时只共享读，宿主若还开着写句柄会撞共享冲突。
    pub(crate) fn create() -> Option<Self> {
        match tempfile::Builder::new().prefix("stabledge-ps-").tempfile() {
            Ok(file) => Some(Self {
                path: file.into_temp_path(),
            }),
            Err(error) => {
                tracing::warn!(%error, "powershell oneshot status file unavailable");
                None
            }
        }
    }

    pub(crate) fn path(&self) -> &std::path::Path {
        &self.path
    }

    /// 进程结束后读取；读不到或为空时 None（解析错误、被强杀、老脚本）。
    pub(crate) fn read(self) -> Option<PsExitStatus> {
        let text = std::fs::read_to_string(&self.path).ok()?;
        parse(&text)
    }
}

/// 第一行 `True` / `False`（收尾跑了）或空（收尾没跑），第二行原生退出码或空，
/// 可选的第三行 [`CD_STOPPED_TEXT`]（只有退出事件会写）。
fn parse(text: &str) -> Option<PsExitStatus> {
    let text = text.trim_start_matches(UTF8_BOM);
    if text.trim().is_empty() {
        return None;
    }
    let mut lines = text.lines().map(str::trim);
    let epilogue_ok = match lines.next().unwrap_or_default() {
        TRUE_TEXT => Some(true),
        FALSE_TEXT => Some(false),
        _ => None,
    };
    let native_code = lines.next().and_then(|code| code.parse::<i32>().ok());
    let cd_stopped = lines.next() == Some(CD_STOPPED_TEXT);
    Some(PsExitStatus {
        epilogue_ok,
        native_code,
        cd_stopped,
    })
}

#[cfg(all(test, target_os = "windows"))]
#[path = "ps_status_exec_tests.rs"]
mod exec_tests;

#[cfg(all(test, target_os = "windows"))]
#[path = "cd_guard_exec_tests.rs"]
mod cd_guard_exec_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_epilogue_and_exiting_lines() {
        let ran = parse("True\r\n3\r\n").expect("status");
        assert_eq!(ran.epilogue_ok, Some(true));
        assert_eq!(ran.native_code, Some(3));
        let bare = parse("\u{feff}\r\n3\r\n").expect("status");
        assert_eq!(bare.epilogue_ok, None);
        assert_eq!(bare.native_code, Some(3));
        let no_native = parse("False\r\n\r\n").expect("status");
        assert_eq!(no_native.epilogue_ok, Some(false));
        assert_eq!(no_native.native_code, None);
        assert!(!no_native.cd_stopped);
        let cd = parse("\r\n\r\ncd\r\n").expect("status");
        assert!(cd.cd_stopped && cd.epilogue_ok.is_none() && cd.native_code.is_none());
        assert!(!parse("\r\n3\r\n\r\n").expect("status").cd_stopped);
        // 原生码超出 i32（4294967295 一类）按「拿不到」处理，不猜。
        assert_eq!(
            parse("True\r\n4294967295\r\n").expect("status").native_code,
            None
        );
    }

    #[test]
    fn empty_file_means_unknown() {
        assert!(parse("").is_none());
        assert!(parse("\u{feff}\r\n").is_none());
    }

    #[test]
    fn epilogue_and_hook_use_the_same_env_name() {
        let env_ref = format!("$env:{STATUS_ENV}");
        assert!(POWERSHELL_EXITING_HOOK.contains(&env_ref));
        assert!(super::super::ps_exit::POWERSHELL_EXIT_EPILOGUE.contains(&env_ref));
        assert!(POWERSHELL_EXITING_HOOK.contains(&format!("$__stabledgeCd = '{CD_STOPPED_TEXT}'")));
        let pattern = crate::process::powershell_utf8::POWERSHELL_CD_STOP_ERROR_ID;
        assert!(POWERSHELL_EXITING_HOOK.contains(&format!("-match '{pattern}'")));
    }

    #[test]
    fn status_file_is_removed_on_drop() {
        let file = StatusFile::create().expect("temp file");
        let path = file.path().to_path_buf();
        assert!(path.exists());
        drop(file);
        assert!(!path.exists());
    }
}
