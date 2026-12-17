# Manual smoke for ui_text (scroll_until text_contains host side). READ-ONLY: it opens its own Notepad on a temp file,
# sends only ui_text (no input op at all), then closes that Notepad by PID and deletes the file. Run:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests/text-smoke.ps1
$ErrorActionPreference = 'Stop'
# BOM-less UTF-8 into host.ps1 (see host-smoke.ps1)
$OutputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
$hostScript = Join-Path $PSScriptRoot '..\payload\worker\host.ps1'
$WINDOW_WAIT_MS = 15000
$POLL_MS = 250
$BUDGET_MS = 3000
$VISIBLE = 'StablEdgeSmokeVisibleLine'
$HIDDEN = 'StablEdgeSmokeHiddenTail'
$FILLER_LINES = 400
$stem = "pc-control-text-smoke-$PID"
$file = Join-Path ([IO.Path]::GetTempPath()) "$stem.txt"
$lines = @("first line $VISIBLE here") + @(1..$FILLER_LINES | ForEach-Object { "filler $_" }) + @("last line $HIDDEN")
[IO.File]::WriteAllLines($file, $lines)
$before = @(Get-Process notepad -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$failed = 0
$np = $null
try {
  Start-Process notepad.exe -ArgumentList "`"$file`""
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $WINDOW_WAIT_MS -and -not $np) {
    Start-Sleep -Milliseconds $POLL_MS
    $np = Get-Process notepad -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id -and $_.MainWindowTitle -like "*$stem*" } | Select-Object -First 1
  }
  if (-not $np) { throw "notepad window for $stem did not appear" }
  $h = [long]$np.MainWindowHandle
  $cmds = @(
    @{ text = $VISIBLE; expect = $true },
    @{ text = $VISIBLE.ToLowerInvariant(); expect = $true },
    @{ text = $HIDDEN; expect = $false },
    @{ text = 'pc-control-no-such-text'; expect = $false }
  )
  $in = for ($i = 0; $i -lt $cmds.Count; $i++) { @{ id = $i + 1; op = 'ui_text'; args = @{ handle = $h; text = $cmds[$i].text; budget_ms = $BUDGET_MS } } | ConvertTo-Json -Compress }
  $out = $in | & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $hostScript
  foreach ($l in $out) {
    $m = $l | ConvertFrom-Json
    if ($m.id -eq 0) { continue }
    $c = $cmds[$m.id - 1]
    $pass = $m.ok -and ([bool]$m.result.found -eq $c.expect) -and (-not $c.expect -or @($m.result.box).Count -eq 4)
    if (-not $pass) { $failed++ }
    $detail = if ($m.ok) { $m.result | ConvertTo-Json -Compress -Depth 4 } else { [string]$m.error }
    if ($detail.Length -gt 300) { $detail = $detail.Substring(0, 300) + '...' }
    Write-Output ("{0} ui_text '{1}' expect found={2} -> {3}" -f $(if ($pass) { 'PASS' } else { 'FAIL' }), $c.text, $c.expect, $detail)
  }
} finally {
  if ($np) { Stop-Process -Id $np.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item $file -ErrorAction SilentlyContinue
}
if ($failed) { Write-Output "FAILED: $failed"; exit 1 }
Write-Output 'ALL OK'
