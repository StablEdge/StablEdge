# Host-side pc.key arguments (host.ps1 'key' branch). NO real input is sent: PcNative's SendInput P/Invoke is
# replaced by a recorder that keeps the virtual-key codes, the same way tests/pause-latency.ps1 does.
# Checks: 'name' works for esc/enter/tab, the 'key' alias works, name wins over key, the result has 'pressed'
# and no 'key' field, key and name give identical results, '[REDACTED]' is BAD_ARGS, unknown keys keep their name.
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests/key-name.ps1
$ErrorActionPreference = 'Stop'
$worker = Join-Path $PSScriptRoot '..\payload\worker'
$hostFile = Join-Path $worker 'host.ps1'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($hostFile, [ref]$null, [ref]$null)
$strings = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.StringConstantExpressionAst] -and
                          $n.StringConstantType -eq 'SingleQuotedHereString' }, $true)
$native = ($strings | Where-Object { $_.Value -match 'public static class PcNative' } | Select-Object -First 1).Value
$SEND_DECL = '[DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);'
if (-not $native.Contains($SEND_DECL)) { Write-Output 'FAIL: SendInput declaration not found in host.ps1'; exit 1 }
$SEND_STUB = 'static uint SendInput(uint n, INPUT[] inputs, int size) { foreach (var i in inputs) PcKeyRec.Add(i.type, i.u.ki.vk, i.u.ki.flags); return n; }'
$rec = @'
public static class PcKeyRec {
  public static System.Collections.Generic.List<string> Events = new System.Collections.Generic.List<string>();
  public static void Add(uint type, ushort vk, uint flags) { lock (Events) Events.Add(type + ":" + vk + ":" + flags); }
  public static void Reset() { lock (Events) Events.Clear(); }
}
'@
$haltSrc = [IO.File]::ReadAllText((Join-Path $worker 'halt-native.cs'))
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition ($native.Replace($SEND_DECL, $SEND_STUB) + $haltSrc + $rec)
$env:PC_CONTROL_HALT_FILE = Join-Path ([IO.Path]::GetTempPath()) ("pc-control-keyname-$PID.flag")
. (Join-Path $worker 'host-scroll.ps1')
foreach ($s in $ast.EndBlock.Statements) {
  $isFn = $s -is [System.Management.Automation.Language.FunctionDefinitionAst]
  $isTable = $s -is [System.Management.Automation.Language.AssignmentStatementAst] -and
             ($s.Left.Extent.Text -in '$VK', '$INPUT_OPS' -or $s.Left.Extent.Text -like '$KEY_*' -or $s.Left.Extent.Text -like '$MSG_KEY_*')
  if ($isFn -or $isTable) { . ([scriptblock]::Create($s.Extent.Text)) }
}

$failed = 0
function Check($label, $ok, $detail = '') { if (-not $ok) { $script:failed++ }; Write-Output ("{0} {1} {2}" -f $(if ($ok) { 'PASS' } else { 'FAIL' }), $label, $detail) }
function Run($a) {
  [PcKeyRec]::Reset()
  try { $r = Invoke-Cmd ([pscustomobject]@{ op = 'key'; args = [pscustomobject]$a }); return @{ ok = $true; result = $r; events = @([PcKeyRec]::Events) } }
  catch { $ex = $_.Exception; while ($ex.InnerException) { $ex = $ex.InnerException }; return @{ ok = $false; error = $ex.Message; events = @([PcKeyRec]::Events) } }
}
$json = { param($r) ($r.result | ConvertTo-Json -Compress) }

foreach ($k in 'esc', 'enter', 'tab') {
  $r = Run @{ name = $k }
  Check "name=$k presses $k" ($r.ok -and $r.result.pressed -eq $k -and $r.result.times -eq 1 -and $r.events.Count -eq 2 -and $r.events[0] -like "1:$($VK[$k]):*") ((& $json $r) + ' ' + ($r.events -join ','))
  Check "name=$k result has no 'key' field" ($r.ok -and -not $r.result.ContainsKey('key'))
}
$byName = Run @{ name = 'enter'; times = 2 }
$byKey = Run @{ key = 'enter'; times = 2 }
Check 'key alias works' ($byKey.ok -and $byKey.result.pressed -eq 'enter' -and $byKey.events.Count -eq 4) (& $json $byKey)
Check 'key and name give identical results' ($byName.ok -and (& $json $byName) -eq (& $json $byKey) -and ($byName.events -join ',') -eq ($byKey.events -join ','))
$both = Run @{ name = 'tab'; key = 'esc' }
Check 'name wins over key' ($both.ok -and $both.result.pressed -eq 'tab' -and $both.events[0] -like "1:$($VK['tab']):*") (& $json $both)
$upper = Run @{ name = 'Enter' }
Check 'pressed is normalized (lower case)' ($upper.ok -and $upper.result.pressed -eq 'enter')
foreach ($a in @(@{ name = '[REDACTED]' }, @{ key = '[REDACTED]' })) {
  $r = Run $a
  Check "redacted $(($a.Keys)[0]) is BAD_ARGS before any input" ((-not $r.ok) -and $r.error -like 'BAD_ARGS:*' -and $r.events.Count -eq 0) $r.error
}
$unk = Run @{ name = 'foo' }
Check 'unknown key keeps its name' ((-not $unk.ok) -and $unk.error -eq 'UNKNOWN_KEY: foo' -and $unk.events.Count -eq 0) $unk.error
$unkAlias = Run @{ key = 'foo' }
Check 'unknown key via alias keeps its name' ((-not $unkAlias.ok) -and $unkAlias.error -eq 'UNKNOWN_KEY: foo') $unkAlias.error
$none = Run @{ times = 1 }
Check 'missing name is BAD_ARGS' ((-not $none.ok) -and $none.error -like 'BAD_ARGS:*' -and $none.events.Count -eq 0) $none.error
Remove-Item Env:PC_CONTROL_HALT_FILE -ErrorAction SilentlyContinue
if ($failed) { Write-Output "FAILED: $failed"; exit 1 }
Write-Output 'ALL OK'
