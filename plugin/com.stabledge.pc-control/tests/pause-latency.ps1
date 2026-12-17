# Host-side pause latency (host.ps1 + halt-native.cs). NO real input is sent: the PcNative source is taken from
# host.ps1 and its SendInput P/Invoke is replaced by a recorder; UIA is replaced by a fake PcUia with a slow Find.
# A threadpool timer writes the halt flag (as the worker does) while the op runs; we report, relative to that write:
#   presses_after  press/move/wheel events that still reached "SendInput" (key-up / button-up releases are always allowed)
#   last_press_ms  flag written -> last such event ("-" = none)
#   act_after      UIA actions (Act invoke / set_value ...) started after the flag
#   return_ms      flag written -> the op returned / threw
#   last_act_ms    flag written -> last such UIA action ("-" = none)
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests/pause-latency.ps1 [-Gate] [-Worker <dir>]
#   -Worker measures another copy of payload/worker (e.g. the pre-fix commit exported with git archive)
$ErrorActionPreference = 'Stop'
$wi = [Array]::IndexOf([string[]]$args, '-Worker')
$worker = if ($wi -ge 0) { $args[$wi + 1] } else { Join-Path $PSScriptRoot '..\payload\worker' }
$hostFile = Join-Path $worker 'host.ps1'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($hostFile, [ref]$null, [ref]$null)
$strings = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.StringConstantExpressionAst] -and
                          $n.StringConstantType -eq 'SingleQuotedHereString' }, $true)
$native = ($strings | Where-Object { $_.Value -match 'public static class PcNative' } | Select-Object -First 1).Value
$SEND_DECL = '[DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);'
if (-not $native.Contains($SEND_DECL)) { Write-Output 'FAIL: SendInput declaration not found in host.ps1'; exit 1 }
$SEND_STUB = 'static uint SendInput(uint n, INPUT[] inputs, int size) { bool press = false; ' +
             'foreach (var i in inputs) if (!PcHalt.IsRelease(i.type, i.u.ki.flags, i.u.mi.flags)) press = true; ' +
             'PcLat.Input(press); return n; }'
$fakes = @'
public static class PcLat {
  static System.Diagnostics.Stopwatch sw = System.Diagnostics.Stopwatch.StartNew();
  static System.Threading.Timer timer;
  public static double FlagAt = -1;
  public static System.Collections.Generic.List<double> Presses = new System.Collections.Generic.List<double>();
  public static System.Collections.Generic.List<double> Acts = new System.Collections.Generic.List<double>();
  public static double Now() { return sw.Elapsed.TotalMilliseconds; }
  public static void Reset() { lock (Presses) { Presses.Clear(); Acts.Clear(); } FlagAt = -1; sw.Restart(); }
  public static void Input(bool press) { if (press) lock (Presses) Presses.Add(Now()); }
  public static void Act() { lock (Presses) Acts.Add(Now()); }
  // writes the flag atomically (tmp + move), like halt-file.mjs
  public static void FlagIn(int ms, string path, string code) {
    timer = new System.Threading.Timer(_ => {
      string tmp = path + ".tmp";
      System.IO.File.WriteAllText(tmp, code); System.IO.File.Move(tmp, path); FlagAt = Now();
    }, null, ms, System.Threading.Timeout.Infinite);
  }
}
public static class PcUia {
  public static int FindMs = 0;
  public static bool ClickPath = false;
  public static object FromHandle(long h) { return new object(); }
  public static System.Collections.Generic.Dictionary<string, object> Find(object root, string n, string nc, string aid, string type,
      string cls, int max, int depth, int nodes, int timeoutMs, bool offscreen) {
    System.Threading.Thread.Sleep(FindMs);
    var hit = new System.Collections.Generic.Dictionary<string, object>(); hit["ref"] = "e1";
    var ms = new System.Collections.Generic.List<object>(); ms.Add(hit);
    var r = new System.Collections.Generic.Dictionary<string, object>(); r["matches"] = ms; r["scanned"] = 1; r["truncated"] = false;
    return r;
  }
  public static System.Collections.Generic.Dictionary<string, object> Act(string id, string action, string value, int maxChars, int timeoutMs) {
    var r = new System.Collections.Generic.Dictionary<string, object>(); r["ref"] = id; r["action"] = action;
    if (ClickPath) { r["method"] = "click"; r["click_at"] = new int[] { 300, 300 }; r["window_handle"] = 0L; }
    else { PcLat.Act(); r["method"] = "invoke_pattern"; }
    return r;
  }
}
'@
$haltSrc = [IO.File]::ReadAllText((Join-Path $worker 'halt-native.cs'))
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition ($native.Replace($SEND_DECL, $SEND_STUB) + $haltSrc + $fakes)

$flag = Join-Path ([IO.Path]::GetTempPath()) ("pc-control-latency-$PID.flag")
$env:PC_CONTROL_HALT_FILE = $flag
. (Join-Path $worker 'host-scroll.ps1')
# host.ps1 functions and the tables they use, without running its startup (Add-Type, DPI, stdin loop)
foreach ($s in $ast.EndBlock.Statements) {
  $isFn = $s -is [System.Management.Automation.Language.FunctionDefinitionAst]
  # $KEY_* are the pc.key field-name constants Key-Name reads
  $isTable = $s -is [System.Management.Automation.Language.AssignmentStatementAst] -and
             ($s.Left.Extent.Text -in '$VK', '$INPUT_OPS' -or $s.Left.Extent.Text -like '$KEY_*' -or $s.Left.Extent.Text -like '$MSG_KEY_*')
  if ($isFn -or $isTable) { . ([scriptblock]::Create($s.Extent.Text)) }
}
function Ensure-Uia { }
function Ensure-Win { }

$TYPE_TEXT = 'a' * 2000
$scenarios = @(
  @{ name = 'type 2000 chars (delay 5ms), flag at 300ms'; op = 'type'; args = @{ text = $TYPE_TEXT; delay_ms = 5 }; flagMs = 300 },
  @{ name = 'drag 400ms, flag at 250ms (mid-drag)'; op = 'drag'; args = @{ x1 = 300; y1 = 300; x2 = 600; y2 = 600; duration_ms = 400 }; flagMs = 250 },
  @{ name = 'key x20, flag at 200ms'; op = 'key'; args = @{ key = 'shift'; times = 20 }; flagMs = 200 },
  @{ name = 'click x3, flag at 100ms'; op = 'click'; args = @{ x = 300; y = 300; clicks = 3 }; flagMs = 100 },
  @{ name = 'scroll smooth 60 steps, flag at 300ms'; op = 'scroll'; args = @{ amount = 10; smooth = 60; x = 300; y = 300 }; flagMs = 300 },
  @{ name = 'ui_action invoke, Find 1500ms, flag at 500ms'; op = 'ui_action'; args = @{ action = 'invoke'; name = 'x' }; flagMs = 500; findMs = 1500 },
  @{ name = 'ui_action click_at, Find 1500ms, flag at 500ms'; op = 'ui_action'; args = @{ action = 'click'; name = 'x' }; flagMs = 500; findMs = 1500; click = $true }
)
Write-Output '| host op | result | presses_after | last_press_ms | act_after | last_act_ms | return_ms |'
Write-Output '|---|---|---|---|---|---|---|'
$rows = @()
foreach ($s in $scenarios) {
  Remove-Item $flag -ErrorAction SilentlyContinue
  [PcUia]::FindMs = [int]$(if ($s.findMs) { $s.findMs } else { 0 }); [PcUia]::ClickPath = [bool]$s.click
  [PcLat]::Reset(); [PcLat]::FlagIn($s.flagMs, $flag, 'USER_PAUSED')
  $res = 'ok'
  try { [void](Invoke-Cmd ([pscustomobject]@{ op = $s.op; args = [pscustomobject]$s.args })) }
  catch { $ex = $_.Exception; while ($ex.InnerException) { $ex = $ex.InnerException }; $res = ($ex.Message -split ':')[0] }
  $end = [PcLat]::Now()
  while ([PcLat]::FlagAt -lt 0) { Start-Sleep -Milliseconds 10 }
  $f = [PcLat]::FlagAt
  $after = @([PcLat]::Presses | Where-Object { $_ -ge $f })
  $acts = @([PcLat]::Acts | Where-Object { $_ -ge $f })
  $last = if ($after.Count) { [Math]::Round($after[-1] - $f) } else { '-' }
  $lastAct = if ($acts.Count) { [Math]::Round($acts[-1] - $f) } else { '-' }
  $row = [pscustomobject]@{ name = $s.name; result = $res; presses = $after.Count; last = $last; acts = $acts.Count; lastAct = $lastAct; ret = [Math]::Round($end - $f) }
  $rows += $row
  Write-Output ("| {0} | {1} | {2} | {3} | {4} | {5} | {6} |" -f $row.name, $row.result, $row.presses, $row.last, $row.acts, $row.lastAct, $row.ret)
}
Remove-Item $flag -ErrorAction SilentlyContinue
Remove-Item "$flag.tmp" -ErrorAction SilentlyContinue
Remove-Item Env:PC_CONTROL_HALT_FILE -ErrorAction SilentlyContinue
# optional gate (used after the fix): -Gate fails when any input or UIA action reached the target > LIMIT ms after the flag
$LIMIT_MS = 50
if ($args -contains '-Gate') {
  $bad = @($rows | Where-Object { $_.acts -gt 0 -or ($_.last -ne '-' -and $_.last -gt $LIMIT_MS) })
  if ($bad.Count) { Write-Output "FAIL: $($bad.Count) op(s) kept acting after the pause"; exit 1 }
  Write-Output 'ALL OK'
}
