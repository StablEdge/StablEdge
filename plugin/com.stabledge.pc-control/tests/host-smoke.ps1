# Starts the real host.ps1 and sends ONLY commands that cannot produce input: ping, and scroll/ui_scroll
# calls that must be rejected with BAD_ARGS / UNKNOWN_REF before anything is sent, plus a read-only
# ui_scroll get. A second pass pre-sets the pause/stop flag and checks input ops are refused before sending. Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests/host-smoke.ps1
$ErrorActionPreference = 'Stop'
# host.ps1 switches the shared console's input code page to UTF-8; from then on (e.g. a second run in the same
# console) the pipe to a child host starts with a BOM and its first JSON line fails ("Invalid JSON primitive").
# Pin both to BOM-less UTF-8, the way the worker writes. Happens on dc92fb30e too: harness issue, not a host change.
$OutputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
$hostScript = Join-Path $PSScriptRoot '..\payload\worker\host.ps1'
$cmds = @(
  @{ op = 'ping'; expect = 'ok' },
  @{ op = 'scroll'; args = @{}; expect = 'BAD_ARGS' },
  @{ op = 'scroll'; args = @{ amount = 1; delta = 120 }; expect = 'BAD_ARGS' },
  @{ op = 'scroll'; args = @{ amount = 51 }; expect = 'BAD_ARGS' },
  @{ op = 'scroll'; args = @{ delta = 6001 }; expect = 'BAD_ARGS' },
  @{ op = 'scroll'; args = @{ delta = 1.5 }; expect = 'BAD_ARGS' },
  @{ op = 'scroll'; args = @{ amount = 0 }; expect = 'BAD_ARGS' },
  @{ op = 'scroll'; args = @{ amount = 1; smooth = 0 }; expect = 'BAD_ARGS' },
  @{ op = 'scroll'; args = @{ amount = 1; smooth = 61; x = 10; y = 10 }; expect = 'BAD_ARGS' },
  @{ op = 'scroll'; args = @{ amount = 1; x = 10 }; expect = 'BAD_ARGS' },
  @{ op = 'scroll'; args = @{ amount = 1; smooth = 'yes' }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'bogus' }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; direction = 'sideways' }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; unit = 'chapter' }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; amount = 0 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'set_percent' }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'set_percent'; vertical_percent = 101 }; expect = 'BAD_ARGS' },
  # budget_ms is validated in Ui-Scroll before the target is resolved or anything is sent; the bogus ref is a
  # second guard: even if validation regressed, the call would stop at UNKNOWN_REF instead of scrolling
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; ref = 'e999999'; budget_ms = 0 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; ref = 'e999999'; budget_ms = $false }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; ref = 'e999999'; budget_ms = 499 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; ref = 'e999999'; budget_ms = 15001 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; ref = 'e999999'; budget_ms = 1000.5 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; ref = 'e999999'; budget_ms = 'abc' }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'get'; ref = 'e999999' }; expect = 'UNKNOWN_REF' },
  @{ op = 'ui_scroll'; args = @{ action = 'get'; ref = 'e999999'; budget_ms = 1000 }; expect = 'UNKNOWN_REF' },
  # get honours budget_ms too (validated the same way, before the target is resolved); get is read-only anyway
  @{ op = 'ui_scroll'; args = @{ action = 'get'; ref = 'e999999'; budget_ms = 0 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'get'; ref = 'e999999'; budget_ms = 499 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'get'; ref = 'e999999'; budget_ms = 15001 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_scroll'; args = @{ action = 'get'; budget_ms = 500 }; expect = 'any' },
  @{ op = 'ui_scroll'; args = @{ action = 'get' }; expect = 'any' },
  # read-only walks with no time left: no UIA call is started, the result is empty + truncated + timeout
  @{ op = 'ui_tree'; args = @{ timeout_ms = 0 }; expect = 'ok'; check = { param($r) $r.truncated -and $r.timeout -and $r.count -eq 0 } },
  @{ op = 'ui_find'; args = @{ name = 'pc-control-smoke-none'; timeout_ms = 0 }; expect = 'ok'; check = { param($r) $r.truncated -and $r.timeout -and $r.scanned -eq 0 } },
  @{ op = 'ui_tree'; args = @{ max_depth = 0; max_nodes = 1 }; expect = 'ok'; check = { param($r) $r.count -eq 1 -and $null -eq $r.timeout } },
  # get_value is read-only (not in the FAILSAFE input set); a bogus ref stops before any read
  @{ op = 'ui_action'; args = @{ action = 'get_value'; ref = 'e999999' }; expect = 'UNKNOWN_REF' },
  # ui_text (read-only text search): arguments are validated before the root is resolved
  @{ op = 'ui_text'; args = @{ ref = 'e999999'; budget_ms = 1000 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_text'; args = @{ ref = 'e999999'; text = '  '; budget_ms = 1000 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_text'; args = @{ ref = 'e999999'; text = ('a' * 201); budget_ms = 1000 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_text'; args = @{ ref = 'e999999'; text = 'a' }; expect = 'BAD_ARGS' },
  @{ op = 'ui_text'; args = @{ ref = 'e999999'; text = 'a'; budget_ms = 499 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_text'; args = @{ ref = 'e999999'; text = 'a'; budget_ms = 5001 }; expect = 'BAD_ARGS' },
  @{ op = 'ui_text'; args = @{ ref = 'e999999'; text = 'a'; budget_ms = 1000 }; expect = 'UNKNOWN_REF' },
  @{ op = 'ui_text'; args = @{ text = 'pc-control-smoke-no-such-text'; budget_ms = 1000 }; expect = 'ok'; check = { param($r) $r.found -eq $false } }
)
$lines = for ($i = 0; $i -lt $cmds.Count; $i++) {
  $c = $cmds[$i]; @{ id = $i + 1; op = $c.op; args = $(if ($c.args) { $c.args } else { @{} }) } | ConvertTo-Json -Compress -Depth 5
}
$out = $lines | & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $hostScript
$failed = 0
foreach ($l in $out) {
  $m = $l | ConvertFrom-Json
  if ($m.id -eq 0) { Write-Output "ready      pid=$($m.result.pid)"; continue }
  $c = $cmds[$m.id - 1]
  $code = if ($m.ok) { 'ok' } else { ([string]$m.error -split ':')[0] }
  $pass = ($c.expect -eq 'any') -or ($c.expect -eq $code)
  if ($pass -and $m.ok -and $c.check) { $pass = [bool](& $c.check $m.result) }
  if (-not $pass) { $failed++ }
  $detail = if ($m.ok) { ($m.result | ConvertTo-Json -Compress -Depth 6) } else { [string]$m.error }
  if ($detail.Length -gt 600) { $detail = $detail.Substring(0, 600) + '...' }
  Write-Output ("{0} #{1} {2} {3} -> {4}" -f $(if ($pass) { 'PASS' } else { 'FAIL' }), $m.id, $c.op, ($c.args | ConvertTo-Json -Compress), $detail)
}
if ($out.Count -ne $cmds.Count + 1) { $failed++; Write-Output "FAIL: expected $($cmds.Count + 1) lines, got $($out.Count)" }

# Second run with a pre-set halt flag (as the worker writes it when the user stops/pauses): every input op
# must be refused by Invoke-Cmd's Assert-NotHalted BEFORE any event is sent; read-only ops still work.
# Safety net: even if the check regressed, PcNative.Send refuses press/move events while the flag exists.
$flag = Join-Path ([IO.Path]::GetTempPath()) ("pc-control-smoke-halt-$PID.flag")
$haltCmds = @(
  @{ op = 'click'; args = @{ x = 10; y = 10 }; expect = 'USER_STOPPED'; flag = 'USER_STOPPED' },
  @{ op = 'scroll'; args = @{ amount = 1 }; expect = 'USER_STOPPED'; flag = 'USER_STOPPED' },
  @{ op = 'key'; args = @{ key = 'shift' }; expect = 'USER_STOPPED'; flag = 'USER_STOPPED' },
  @{ op = 'ui_scroll'; args = @{ action = 'scroll'; ref = 'e999999' }; expect = 'USER_STOPPED'; flag = 'USER_STOPPED' },
  @{ op = 'type'; args = @{ text = 'x' }; expect = 'USER_PAUSED'; flag = 'USER_PAUSED' },
  @{ op = 'ping'; expect = 'ok'; flag = 'USER_STOPPED' }
)
try {
  $env:PC_CONTROL_HALT_FILE = $flag
  for ($i = 0; $i -lt $haltCmds.Count; $i++) {
    $c = $haltCmds[$i]
    [IO.File]::WriteAllText($flag, $c.flag)
    $line = @{ id = 1; op = $c.op; args = $(if ($c.args) { $c.args } else { @{} }) } | ConvertTo-Json -Compress -Depth 5
    $o = @($line | & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $hostScript)
    $m = $o | Select-Object -Last 1 | ConvertFrom-Json
    $code = if ($m.ok) { 'ok' } else { ([string]$m.error -split ':')[0] }
    $pass = ($o.Count -eq 2) -and ($code -eq $c.expect)
    if (-not $pass) { $failed++ }
    Write-Output ("{0} halt[{1}] {2} {3} -> {4}" -f $(if ($pass) { 'PASS' } else { 'FAIL' }), $c.flag, $c.op, ($c.args | ConvertTo-Json -Compress), $(if ($m.ok) { 'ok' } else { [string]$m.error }))
  }
} finally {
  Remove-Item $flag -ErrorAction SilentlyContinue
  Remove-Item Env:PC_CONTROL_HALT_FILE -ErrorAction SilentlyContinue
}
if ($failed) { Write-Output "FAILED: $failed"; exit 1 }
Write-Output 'ALL OK'
