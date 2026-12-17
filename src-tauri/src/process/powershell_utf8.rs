//! PowerShell 会话的 UTF-8 前导脚本（oneshot `-Command` 与常驻 `-EncodedCommand` 共用）。
//!
//! Windows PowerShell 5.1 在中文系统上：原生程序输出按 GBK 解读，`$OutputEncoding`
//! 为 ASCII（管道传给原生程序的中文变 `?`），`Get-Content` 把无 BOM 的 UTF-8 当 GBK
//! 读，`Set-Content` 写 GBK、`>`/`Out-File` 写 UTF-16LE。5.1 的 `utf8` 写入带 BOM，
//! 这是它唯一能写的 UTF-8 形式；PowerShell 7 下同名取值即无 BOM。
//!
//! agent 前导另带 [`POWERSHELL_CD_GUARD`]（cd 失败停本行）。用户终端不加载这整段前导。

/// 控制台与原生程序管道统一为无 BOM UTF-8。
pub(crate) const POWERSHELL_UTF8_CONSOLE: &str = "$__stabledgeUtf8 = New-Object System.Text.UTF8Encoding $false; [Console]::OutputEncoding = $__stabledgeUtf8; $OutputEncoding = $__stabledgeUtf8";

/// 文件类 cmdlet（含 `>` 重定向）默认按 UTF-8 读写。
pub(crate) const POWERSHELL_UTF8_FILE_DEFAULTS: &str = "foreach ($__stabledgeCmdlet in 'Get-Content','Set-Content','Add-Content','Out-File','Select-String','Import-Csv','Export-Csv') { $PSDefaultParameterValues[\"$($__stabledgeCmdlet):Encoding\"] = 'utf8' }";

/// Agent 自己写的 `cd` / `sl` / `chdir` / `pushd`（Set-Location / Push-Location）失败时停下本行（Q-47）。
///
/// 默认失败只是非终止错误，`cd 不存在; npm install` 会在原目录接着跑。这里用
/// `$PSDefaultParameterValues` 把默认 `-ErrorAction` 给成 Stop：失败变成脚本终止错误，本行余下的语句
/// 不跑、`$?` 为假（oneshot 退出码 1，常驻会话折叠码 1），常驻会话本身照样回到提示符。只是停终端里的
/// 这一行，不报 ISSUE、不中断 Agent。
///
/// 默认值是脚本块，每次绑定时在调用方作用域里求值（PS 5.1 实测）：
/// - 显式 `-ErrorAction` 优先，脚本块不运行，照写执行；
/// - `$ErrorActionPreference` 不是默认的 Continue 时照它办（含函数内局部设置）；
/// - 调用栈里有脚本文件（`.ps1`、模块）时照写执行：只管 Agent 直接写的命令；
/// - `try { cd x } catch {}` 的 catch 会接到；`cd x 2>$null` 不再静默继续（要继续请显式写 -ErrorAction）。
///
/// 被停下时 `$Error[0]` 是包着 Set-Location / Push-Location 错误记录的 `ActionPreferenceStopException`
/// （`-ErrorAction Continue` 时只是普通 ErrorRecord）；常驻会话的提示符与 oneshot 的退出事件据此报
/// `hint=cd_failed`（`terminal::shell_integration`、`ps_status`），判据见 `POWERSHELL_CD_STOP_ERROR_ID`。
pub(crate) const POWERSHELL_CD_GUARD: &str = "foreach ($__stabledgeCmdlet in 'Set-Location','Push-Location') { $PSDefaultParameterValues[\"$($__stabledgeCmdlet):ErrorAction\"] = { if ($ErrorActionPreference -ne 'Continue') { [string]$ErrorActionPreference } elseif (Get-PSCallStack | Where-Object { $_.ScriptName }) { 'Continue' } else { 'Stop' } } }";

/// 「本行被 cd 失败停下」的判据：`$Error[0]` 是 `ActionPreferenceStopException`，且它的错误记录 id 匹配
/// 这个正则（PowerShell 脚本里的 `-match` 右值）。两段脚本是字面量，里面各写一份；这里只供单测核对
/// 两处写的是同一串。
#[cfg(test)]
pub(crate) const POWERSHELL_CD_STOP_ERROR_ID: &str =
    r",Microsoft\.PowerShell\.Commands\.(Set|Push)LocationCommand$";

/// agent 会话的完整前导：控制台 + 文件默认编码 + cd 失败停本行。
pub(crate) fn powershell_utf8_preamble() -> String {
    format!("{POWERSHELL_UTF8_CONSOLE}; {POWERSHELL_UTF8_FILE_DEFAULTS}; {POWERSHELL_CD_GUARD}")
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn oneshot_powershell_reads_writes_and_captures_utf8() {
        let dir = tempfile::Builder::new().prefix("编码_").tempdir().unwrap();
        std::fs::write(dir.path().join("nobom.txt"), "无BOM内容".as_bytes()).unwrap();
        let script = [
            "Get-Content nobom.txt",
            "'写入内容' | Set-Content set.txt",
            "'重定向内容' > redirect.txt",
            "$captured = cmd /c \"echo 原生输出\"; \"captured:$captured\"",
        ]
        .join("; ");
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command"])
            .arg(format!("{}; {script}", powershell_utf8_preamble()))
            .current_dir(dir.path())
            .output()
            .unwrap();
        let stdout = String::from_utf8(out.stdout).expect("stdout is utf-8");
        assert!(stdout.contains("无BOM内容"), "{stdout:?}");
        assert!(stdout.contains("captured:原生输出"), "{stdout:?}");
        for file in ["set.txt", "redirect.txt"] {
            let bytes = std::fs::read(dir.path().join(file)).unwrap();
            let text = std::str::from_utf8(&bytes).expect("file is utf-8");
            assert!(
                text.trim_start_matches('\u{feff}').contains("内容"),
                "{file}: {text:?}"
            );
        }
    }
}
