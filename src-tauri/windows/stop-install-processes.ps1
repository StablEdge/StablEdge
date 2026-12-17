<#
.SYNOPSIS
  安装 / 卸载前释放安装目录：结束占用它的进程（连同子进程树），直到不再有占用或超时。

.DESCRIPTION
  由 NSIS 钩子（stop-install-processes.nsh）释放到 $PLUGINSDIR 后调用。

  占用判定两条：
  1. 可执行文件位于安装目录内（主程序、sidecar、内置 python / node / git / rg 等）；
  2. 运行时类进程从安装目录加载了模块——例如用内置 Python 建的 venv，其解释器在
     安装目录外，却加载着安装目录里的 python3*.dll / *.pyd。

  进程路径一律经 CIM 读取：NSIS 安装器是 32 位进程，由它拉起的 32 位 PowerShell
  里 `Get-Process` 读不到 64 位进程的 `.Path`，按路径匹配会全部落空。

  自身的祖先进程不算占用：升级时旧卸载器以 `_?=$INSTDIR` 在安装目录内原地运行，
  不排除就会把正在执行的卸载器结束掉。

.OUTPUTS
  退出码 0：安装目录已无占用；1：超时后仍有占用，明细写入 -ReportPath（单行）。
#>
param(
    [Parameter(Mandatory = $true)][string]$InstallDir,
    [string]$ReportPath = '',
    [int]$TimeoutSeconds = 20
)

$ErrorActionPreference = 'SilentlyContinue'

$PollIntervalMs = 700
$ReportMaxEntries = 8
$ExitCleared = 0
$ExitStillLocked = 1
# 只对这些映像名做模块扫描：枚举全部进程的模块太慢，且只有运行时类进程会借用内置 runtime。
$RuntimeImageNames = @('python', 'pythonw', 'node', 'git', 'bash', 'sh', 'rg', 'esbuild', 'tsx')

$root = ([IO.Path]::GetFullPath($InstallDir)).TrimEnd('\') + '\'

function Test-UnderRoot([string]$Path) {
    return [bool]$Path -and $Path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)
}

function Get-SelfAncestry([object[]]$Processes) {
    $parentOf = @{}
    foreach ($p in $Processes) { $parentOf[[int]$p.ProcessId] = [int]$p.ParentProcessId }
    $chain = @{}
    $current = $PID
    while ($current -and -not $chain.ContainsKey($current)) {
        $chain[$current] = $true
        $current = $parentOf[$current]
    }
    return $chain
}

function Get-Holders {
    $processes = @(Get-CimInstance Win32_Process)
    $exempt = Get-SelfAncestry $processes
    $holders = @{}
    foreach ($p in $processes) {
        $id = [int]$p.ProcessId
        if ($exempt.ContainsKey($id)) { continue }
        if (Test-UnderRoot $p.ExecutablePath) {
            $holders[$id] = "$($p.Name)#$id"
        }
    }
    foreach ($p in @(Get-Process -Name $RuntimeImageNames)) {
        if ($exempt.ContainsKey($p.Id) -or $holders.ContainsKey($p.Id)) { continue }
        $module = $p.Modules | Where-Object { Test-UnderRoot $_.FileName } | Select-Object -First 1
        if ($module) {
            $holders[$p.Id] = "$($p.ProcessName).exe#$($p.Id)"
        }
    }
    return $holders
}

function Stop-Holders([hashtable]$Holders) {
    foreach ($id in $Holders.Keys) {
        # /T 连同子进程树：测试运行器、终端里起的子进程不在安装目录内，但会随父进程一起残留。
        & taskkill.exe /F /T /PID $id 2>&1 | Out-Null
    }
}

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while ($true) {
    $holders = Get-Holders
    if ($holders.Count -eq 0) {
        Write-Output "install dir released: $root"
        exit $ExitCleared
    }
    Write-Output ("stopping {0} process(es): {1}" -f $holders.Count, (($holders.Values | Sort-Object) -join ', '))
    if ((Get-Date) -ge $deadline) { break }
    Stop-Holders $holders
    Start-Sleep -Milliseconds $PollIntervalMs
}

$summary = ($holders.Values | Sort-Object | Select-Object -First $ReportMaxEntries) -join ', '
if ($holders.Count -gt $ReportMaxEntries) { $summary += ', ...' }
Write-Output "install dir still in use: $summary"
if ($ReportPath) {
    [IO.File]::WriteAllText($ReportPath, $summary, (New-Object Text.UTF8Encoding $false))
}
exit $ExitStillLocked
