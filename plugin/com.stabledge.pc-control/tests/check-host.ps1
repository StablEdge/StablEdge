# Offline checks for the pc-control host (no input is sent, no GUI is touched):
#   1. every payload/worker/*.ps1 parses without syntax errors
#   2. every payload .ps1/.cs is pure ASCII (Windows PowerShell 5.1 reads BOM-less files as ANSI)
#   3. the C# sources compile exactly the way host.ps1 compiles them (PcNative + halt-native.cs in one Add-Type;
#      PcUia + uia-walk.cs + uia-scroll.cs in one Add-Type; PcWin)
#   4. FAILSAFE call sites (static AST check): Invoke-Cmd calls Assert-NotParked, the Wheel-Scroll event loop
#      calls Assert-NotParked, Assert-NotParked is defined once (host-scroll.ps1) and dot-sourced before
#      Invoke-Cmd is defined
#   5. PAUSE/STOP: every Assert-NotParked call site is paired with Assert-NotHalted, PcNative.Send checks the
#      halt flag, and the overlay sources compile, exclude themselves from capture and are click-through
#   6. the halt check fails closed (an unreadable flag stops input) and detects releases by bit mask
#   7. uia-scroll.cs Budget.Call reports the name of the call that timed out (each call site passes its own)
#   8. Walk / Read are bounded per call; 9. ui_text is read-only and budget-bounded
#  10. abandoned UIA readers are capped (MAX_ABANDONED_READERS): at the cap reads fail fast, the count drains
#  11. manifest: host_only_methods is exactly the three control.* methods, all of them are in worker.initialize methods,
#      minimum_app_version is 0.4.5
#  12. pause latency checkpoints: ui_action re-checks the halt flag after the selector search (before Act) and after
#      Focus; ScrollPattern steps re-check it (HaltCheck wired by Ensure-Uia); bar pause/stop/end fire on press
# Run in a fresh process:  powershell -NoProfile -ExecutionPolicy Bypass -File tests/check-host.ps1
$ErrorActionPreference = 'Stop'
$worker = Join-Path $PSScriptRoot '..\payload\worker'
$failed = 0

foreach ($f in Get-ChildItem $worker -Filter *.ps1) {
  $tokens = $null; $errs = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$tokens, [ref]$errs)
  if ($errs.Count) { $failed++; $errs | ForEach-Object { Write-Output "PARSE FAIL $($f.Name): $($_.Message) @ line $($_.Extent.StartLineNumber)" } }
  else { Write-Output "parse ok   $($f.Name)" }
}

foreach ($f in Get-ChildItem $worker | Where-Object { $_.Extension -in '.ps1', '.cs' }) {
  $bad = @([IO.File]::ReadAllBytes($f.FullName) | Where-Object { $_ -gt 127 }).Count
  if ($bad) { $failed++; Write-Output "ASCII FAIL $($f.Name): $bad non-ASCII bytes" } else { Write-Output "ascii ok   $($f.Name)" }
}

# pull the here-string sources out of host.ps1 via the AST (no execution of host.ps1)
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $worker 'host.ps1'), [ref]$null, [ref]$null)
$strings = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.StringConstantExpressionAst] -and
                          $n.StringConstantType -eq 'SingleQuotedHereString' }, $true)
$native = ($strings | Where-Object { $_.Value -match 'public static class PcNative' } | Select-Object -First 1).Value
$assign = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] }, $true)
function Src($name) { ($assign | Where-Object { $_.Left.Extent.Text -eq $name } | Select-Object -First 1).Right.Extent.Text -replace "^@'\r?\n", '' -replace "\r?\n'@$", '' }
$uia = Src '$script:UIA_SRC'
$win = Src '$script:WIN_SRC'
$scroll = [IO.File]::ReadAllText((Join-Path $worker 'uia-scroll.cs'))
# uia-walk.cs is the second part of the partial class PcUia (Walk/Tree/Find/Read/RunTimed)
$walkSrc = [IO.File]::ReadAllText((Join-Path $worker 'uia-walk.cs'))
# uia-text.cs (visible text search for scroll_until text_contains) follows uia-scroll.cs in the same Add-Type
$textSrc = [IO.File]::ReadAllText((Join-Path $worker 'uia-text.cs'))
# host.ps1 appends halt-native.cs to the PcNative source in one Add-Type (PcNative.Send calls PcHalt)
$haltSrc = [IO.File]::ReadAllText((Join-Path $worker 'halt-native.cs'))

function Try-Compile([string]$label, [scriptblock]$body) {
  try { & $body; Write-Output "compile ok $label" }
  catch { $script:failed++; Write-Output "COMPILE FAIL $label`: $($_.Exception.Message)" }
}

Add-Type -AssemblyName System.Drawing
Try-Compile 'PcNative + halt-native.cs' { Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition ($native + $haltSrc) }
Try-Compile 'PcUia + uia-walk.cs + uia-scroll.cs + uia-text.cs' {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
  $names = @('UIAutomationClient', 'UIAutomationTypes', 'WindowsBase')
  $refs = @([AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $names -contains $_.GetName().Name } | ForEach-Object { $_.Location })
  Add-Type -ReferencedAssemblies $refs -TypeDefinition ($uia + $walkSrc + $scroll + $textSrc)
  if (-not ([PcScroll.PcUiaScroll].Assembly -eq [PcUia].Assembly)) { throw 'PcUiaScroll is not in the PcUia assembly' }
}
Try-Compile 'PcWin' { Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $win }

$GUARD = 'Assert-NotParked'
$scrollAst = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $worker 'host-scroll.ps1'), [ref]$null, [ref]$null)
function Func($root, [string]$name) {
  $root.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
}
function Calls($root, [string]$name) {
  @($root.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq $name }, $true))
}
function Assert-Static([string]$label, [bool]$ok) {
  if ($ok) { Write-Output "static ok  $label" } else { $script:failed++; Write-Output "STATIC FAIL $label" }
}
$invoke = @(Func $ast 'Invoke-Cmd')
$wheel = @(Func $scrollAst 'Wheel-Scroll')
$loopTypes = @([System.Management.Automation.Language.LoopStatementAst])
$wheelLoops = if ($wheel.Count -eq 1) { @($wheel[0].Body.FindAll({ param($n) $n -is $loopTypes[0] }, $true)) } else { @() }
$loopGuards = @($wheelLoops | ForEach-Object { Calls $_ $GUARD })
$defs = @(Func $ast $GUARD) + @(Func $scrollAst $GUARD)
$dot = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] -and
                        $n.InvocationOperator -eq 'Dot' -and $n.Extent.Text -match 'host-scroll\.ps1' }, $true))
Assert-Static 'Invoke-Cmd calls Assert-NotParked' ($invoke.Count -eq 1 -and (Calls $invoke[0].Body $GUARD).Count -ge 1)
Assert-Static 'Wheel-Scroll loop calls Assert-NotParked' ($wheelLoops.Count -ge 1 -and $loopGuards.Count -ge 1)
Assert-Static 'Assert-NotParked defined once, in host-scroll.ps1' ($defs.Count -eq 1 -and @(Func $scrollAst $GUARD).Count -eq 1)
Assert-Static 'host-scroll.ps1 dot-sourced before Invoke-Cmd' ($dot.Count -eq 1 -and $invoke.Count -eq 1 -and
                                                              $dot[0].Extent.StartOffset -lt $invoke[0].Extent.StartOffset)

# ---- 5. pause/stop checkpoints + overlay ----
$HALT = 'Assert-NotHalted'
$parkedSites = @(Calls $ast $GUARD) + @(Calls $scrollAst $GUARD)
$unpaired = @($parkedSites | Where-Object {
  $blk = $_.Parent
  while ($null -ne $blk -and -not ($blk -is [System.Management.Automation.Language.StatementBlockAst] -or
                                   $blk -is [System.Management.Automation.Language.NamedBlockAst])) { $blk = $blk.Parent }
  $null -eq $blk -or (Calls $blk $HALT).Count -eq 0
})
Assert-Static 'every Assert-NotParked site also calls Assert-NotHalted' ($parkedSites.Count -ge 3 -and $unpaired.Count -eq 0)
Assert-Static 'Invoke-Cmd calls Assert-NotHalted' ($invoke.Count -eq 1 -and (Calls $invoke[0].Body $HALT).Count -ge 1)
Assert-Static 'Wheel-Scroll loop calls Assert-NotHalted' (@($wheelLoops | ForEach-Object { Calls $_ $HALT }).Count -ge 1)
Assert-Static 'Assert-NotHalted defined once, in host-scroll.ps1' ((@(Func $ast $HALT).Count + @(Func $scrollAst $HALT).Count) -eq 1 -and
                                                                 @(Func $scrollAst $HALT).Count -eq 1)
Assert-Static 'PcNative.Send checks the halt flag before input' ($native -match 'static void Send\(params INPUT\[\] arr\) \{\s*foreach[^\n]*CheckHalt\(\)')
$hotkeyFn = $invoke[0].Body.FindAll({ param($n) $n -is [System.Management.Automation.Language.StringConstantExpressionAst] -and $n.Value -eq 'hotkey' }, $true)
Assert-Static 'hotkey/key/drag check the halt flag between presses' ((Calls $invoke[0].Body $HALT).Count -ge 4 -and $hotkeyFn.Count -ge 1)

$ovScript = Join-Path $worker 'overlay.ps1'
. $ovScript
$ovSrc = (Overlay-Paths | ForEach-Object { [IO.File]::ReadAllText($_) }) -join "`n"
Try-Compile 'PcOverlay (overlay-*.cs)' { Add-Type -ReferencedAssemblies (Overlay-References) -Path (Overlay-Paths) }
Assert-Static 'overlay excludes itself from capture (WDA_EXCLUDEFROMCAPTURE)' ($ovSrc -match 'SetWindowDisplayAffinity' -and $ovSrc -match 'WDA_EXCLUDEFROMCAPTURE = 0x00000011' -and
                                                                               $ovSrc -match 'Excluded = Native\.Exclude\(Handle\)')
Assert-Static 'overlay windows are layered, click-through, no-activate' ($ovSrc -match 'WS_EX_LAYERED' -and $ovSrc -match 'WS_EX_NOACTIVATE' -and
                                                                         $ovSrc -match 'clickThrough \? Native\.WS_EX_TRANSPARENT' -and $ovSrc -match 'new Layer\(true\)')
Assert-Static 'overlay uses per-pixel alpha (UpdateLayeredWindow) and per-monitor DPI' ($ovSrc -match 'UpdateLayeredWindow' -and $ovSrc -match 'GetDpiForMonitor')
Assert-Static 'overlay ignores injected (agent) clicks on the control bar' ($ovSrc -match 'if \(Native\.Injected\(\)\) return true;')
Assert-Static 'overlay registers global hotkeys' ($ovSrc -match 'RegisterHotKey')

# ---- 5b. cursor follow layer (overlay-follow.cs) ----
$followFile = Join-Path $worker 'overlay-follow.cs'
$followSrc = if (Test-Path $followFile) { [IO.File]::ReadAllText($followFile) } else { '' }
Assert-Static 'overlay-follow.cs is compiled with the overlay (OVERLAY_SOURCES)' ($script:OVERLAY_SOURCES -contains 'overlay-follow.cs' -and $followSrc -ne '')
Try-Compile 'PcOverlay.Follow (overlay-follow.cs)' { if (-not ('PcOverlay.Follow' -as [type])) { throw 'PcOverlay.Follow type missing' } }
Assert-Static 'follow layer is click-through (WS_EX_TRANSPARENT via Layer(true))' ($followSrc -match 'new Layer\(true\)' -and
  $followSrc -match 'WS_EX_TRANSPARENT' -and $ovSrc -match 'clickThrough \? Native\.WS_EX_TRANSPARENT')
Assert-Static 'follow layer is excluded from capture and counted in ready.affinity' ($followSrc -match 'layer\.Excluded' -and
  $ovSrc -match 'Excluded = Native\.Exclude\(Handle\)' -and $ovSrc -match '&& follow\.Excluded')
Assert-Static 'follow layer reads the real cursor (GetCursorPos) with per-monitor DPI' ($followSrc -match 'GetCursorPos' -and $followSrc -match 'Native\.ScaleAt\(p\.X, p\.Y\)')
$pluginRoot = Join-Path $PSScriptRoot '..'
$cursorHits = @(Get-ChildItem $pluginRoot -Recurse -File | Where-Object { $_.FullName -ne $PSCommandPath } |
  Select-String -Pattern 'SetSystemCursor', 'SPI_SETCURSORS' -SimpleMatch)
Assert-Static 'plugin never changes the system cursor (no SetSystemCursor / SPI_SETCURSORS)' ($cursorHits.Count -eq 0)
$hostText = Get-Content -Raw (Join-Path $worker 'host.ps1')
Assert-Static 'host.ps1 does not reference overlay-follow' ($hostText -notmatch 'overlay-follow' -and $hostText -notmatch 'PcOverlay')

# ---- 6. halt flag fails closed + release detection by bit mask (halt-native.cs) ----
$haltBody = if ($haltSrc -match '(?s)public static void CheckHalt\(\) \{(.*?)\n  \}') { $Matches[1] } else { '' }
# the only early returns are "flag file absent"; a failed read never returns, it falls through to USER_STOPPED
$returns = @([regex]::Matches($haltBody, 'return;'))
$okReturns = @([regex]::Matches($haltBody, '!System\.IO\.File\.Exists\(f\)\) return;'))
Assert-Static 'CheckHalt: a failed read never lets input through (fail closed)' ($haltBody -ne '' -and
  $haltBody -notmatch 'catch[^}]*return' -and $returns.Count -eq $okReturns.Count -and
  $haltBody -match 'HALT_READ_ATTEMPTS' -and $haltBody -match 'if \(code != HALT_PAUSED\) code = HALT_STOPPED;\s*throw ')
Assert-Static 'host.ps1 compiles halt-native.cs together with PcNative' ((Get-Content -Raw (Join-Path $worker 'host.ps1')) -match
  "-TypeDefinition \(\`$script:NATIVE_SRC \+ \[IO\.File\]::ReadAllText\(\(Join-Path \`$PSScriptRoot 'halt-native\.cs'\)\)\)")
# behaviour (no input is sent): an unreadable flag is a stop; release detection uses masks
$probeFlag = Join-Path ([IO.Path]::GetTempPath()) ("pc-control-check-halt-$PID.flag")
$lockedResult = $null
try {
  [IO.File]::WriteAllText($probeFlag, 'USER_PAUSED')
  [PcHalt]::HaltFile = $probeFlag
  $lock = [IO.File]::Open($probeFlag, 'Open', 'ReadWrite', 'None')
  try { [PcHalt]::CheckHalt(); $lockedResult = 'passed' } catch { $ex = $_.Exception; while ($ex.InnerException) { $ex = $ex.InnerException }; $lockedResult = $ex.Message }
  finally { $lock.Dispose() }
} finally { [PcHalt]::HaltFile = $null; Remove-Item $probeFlag -ErrorAction SilentlyContinue }
Assert-Static 'CheckHalt: flag exists but cannot be read => USER_STOPPED' ([string]$lockedResult -like 'USER_STOPPED:*')
$absUp = [PcHalt]::MOUSEEVENTF_LEFTUP -bor 0x8000 -bor 0x4000   # LEFTUP | ABSOLUTE | VIRTUALDESK
$absMoveUp = $absUp -bor [PcHalt]::MOUSEEVENTF_MOVE
Assert-Static 'IsRelease: up+ABSOLUTE is a release; up+MOVE, down, wheel, key down are not' (
  [PcHalt]::IsRelease([PcHalt]::INPUT_MOUSE, 0, $absUp) -and
  [PcHalt]::IsRelease([PcHalt]::INPUT_KEYBOARD, [PcHalt]::KEYEVENTF_KEYUP, 0) -and
  -not [PcHalt]::IsRelease([PcHalt]::INPUT_MOUSE, 0, $absMoveUp) -and
  -not [PcHalt]::IsRelease([PcHalt]::INPUT_MOUSE, 0, [PcHalt]::MOUSEEVENTF_LEFTDOWN) -and
  -not [PcHalt]::IsRelease([PcHalt]::INPUT_MOUSE, 0, [PcHalt]::MOUSEEVENTF_WHEEL) -and
  -not [PcHalt]::IsRelease([PcHalt]::INPUT_KEYBOARD, 0, 0))
Assert-Static 'no bare INPUT type / flag literals in the halt check' ($haltSrc -notmatch '==\s*0x' -and $haltSrc -notmatch 'type == 1')

# ---- 11. manifest host-only methods (static) ----
# plugin.json is BOM-less UTF-8: read it explicitly as UTF-8 (Get-Content in PS 5.1 would decode it as ANSI)
$pluginJson = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\plugin.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
$expectedHostOnly = @('control.turn_end', 'control.resume', 'control.status')
$hostOnly = @($pluginJson.workers[0].host_only_methods)
Assert-Static 'plugin.json host_only_methods is exactly the three control.* methods' (
  $hostOnly.Count -eq $expectedHostOnly.Count -and (@(Compare-Object $hostOnly $expectedHostOnly -SyncWindow 0).Count -eq 0))
$ctlConst = [IO.File]::ReadAllText((Join-Path $worker 'control-constants.mjs'))
$mainText = [IO.File]::ReadAllText((Join-Path $worker 'main.mjs'))
$constHits = @($expectedHostOnly | Where-Object { $ctlConst -match ('"' + [regex]::Escape($_) + '"') })
Assert-Static 'every host-only method is in worker.initialize methods (OPERATIONS includes HOST_ONLY_METHODS)' (
  $constHits.Count -eq $expectedHostOnly.Count -and
  $ctlConst -match 'HOST_ONLY_METHODS = Object\.freeze\(\[HOST_METHOD\.TURN_END, HOST_METHOD\.RESUME, HOST_METHOD\.STATUS\]\)' -and
  $mainText -match 'const OPERATIONS = \[\.\.\.Object\.keys\(OPS\), \.\.\.HOST_ONLY_METHODS\]\.sort\(\);' -and
  $mainText -match 'methods: OPERATIONS,')
Assert-Static 'minimum_app_version is 0.4.5' ($pluginJson.minimum_app_version -eq '0.4.5')

# ---- 12. pause latency checkpoints (static) ----
$uiAct = @(Func $ast 'Ui-Action')
$uiBody = if ($uiAct.Count -eq 1) { $uiAct[0].Body.Extent.Text } else { '' }
$actAt = $uiBody.IndexOf('[PcUia]::Act(')
$focusAt = $uiBody.IndexOf('[PcNative]::Focus($wh)')
Assert-Static 'Ui-Action checks the halt flag before Act (UIA actions bypass PcNative.Send)' ($actAt -gt 0 -and
  $uiBody.LastIndexOf('Assert-NotHalted', $actAt) -gt $uiBody.IndexOf('[PcUia]::Find('))
Assert-Static 'Ui-Action checks the halt flag after Focus, before click/type' ($focusAt -gt 0 -and
  $uiBody.IndexOf('Assert-NotHalted', $focusAt) -gt 0 -and $uiBody.IndexOf('Assert-NotHalted', $focusAt) -lt $uiBody.IndexOf("if (`$r.ContainsKey('click_at')) {", $focusAt))
$hostAll = [IO.File]::ReadAllText((Join-Path $worker 'host.ps1'))
Assert-Static 'Ensure-Uia wires PcUiaScroll.HaltCheck to Assert-NotHalted; DoScroll/DoSetPercent call it' (
  $hostAll -match '\[PcScroll\.PcUiaScroll\]::HaltCheck = \[Action\]\{ Assert-NotHalted \}' -and
  ([regex]::Matches($scroll, 'if \(HaltCheck != null\) HaltCheck\(\);')).Count -ge 2)
Assert-Static 'control bar pause/stop/end fire on WM_LBUTTONDOWN' ($ovSrc -match 'if \(firedOnPress\) OnClick\(buttons\[pressed\]\.Action\);' -and
  $ovSrc -match 'return action == ACT_PAUSE \|\| action == ACT_STOP \|\| action == ACT_END;')

# ---- 7. Budget.Call names the call that timed out (uia-scroll.cs) ----
# static: every b.Call(...) passes a Call* name constant first, the names are distinct, the message is a template
$budgetSrc = $scroll + "`n" + $textSrc
$budgetCalls = @([regex]::Matches($budgetSrc, '\bb\.Call\(([^,]+),'))
$callNames = @([regex]::Matches($budgetSrc, 'public const string (Call[A-Za-z]+) = "([^"]+)";') | Where-Object { $_.Groups[1].Value -ne 'CallTimeoutTemplate' })
$nameValues = @($callNames | ForEach-Object { $_.Groups[2].Value })
Assert-Static 'every Budget.Call site passes a Call* name constant' ($budgetCalls.Count -ge 7 -and
  @($budgetCalls | Where-Object { $_.Groups[1].Value.Trim() -notmatch '^Call[A-Za-z]+$' }).Count -eq 0)
Assert-Static 'Budget.Call names are distinct' ($nameValues.Count -ge 7 -and @($nameValues | Select-Object -Unique).Count -eq $nameValues.Count)
Assert-Static 'Budget.Call timeout text comes from a template, not a hard-coded ScrollPattern message' (
  $scroll -match 'string\.Format\(CallTimeoutTemplate, name, capMs\)' -and $scroll -notmatch 'ScrollPattern call did not return')
# behaviour (no UIA, no input): a call that overruns its own cap reports ITS name
Add-Type -TypeDefinition @'
public static class PcCheckSleep {
  public static System.Action Sleep(int ms) { return () => System.Threading.Thread.Sleep(ms); }
}
'@
$CHECK_STUCK_MS = 1500
$CHECK_CAP_MS = 200
$CHECK_BUDGET_MS = 5000
$budgetType = [PcScroll.PcUiaScroll].GetNestedType('Budget', [Reflection.BindingFlags]'NonPublic,Public')
function Budget-TimeoutMessage([string]$callName) {
  # ::new(), not New-Object: an empty collection written to the pipeline would be assigned as $null
  $res = [System.Collections.Generic.Dictionary[string,object]]::new()
  # [object[]] + [int]: reflection rejects PSObject-wrapped arguments
  $ctorArgs = [object[]]@([int]$CHECK_BUDGET_MS, $res)
  $bud = [Activator]::CreateInstance($budgetType, [Reflection.BindingFlags]'Instance,NonPublic,Public', $null, $ctorArgs, $null)
  $callArgs = [object[]]@([string]$callName, [PcCheckSleep]::Sleep($CHECK_STUCK_MS), [int]$CHECK_CAP_MS, [int]0)
  try { [void]$budgetType.GetMethod('Call').Invoke($bud, $callArgs); return 'returned' }
  catch { $ex = $_.Exception; while ($ex.InnerException) { $ex = $ex.InnerException }; return $ex.Message }
}
$msgAuto = Budget-TimeoutMessage ([PcScroll.PcUiaScroll]::CallAutoTarget)
$msgScroll = Budget-TimeoutMessage ([PcScroll.PcUiaScroll]::CallScrollVertical)
Assert-Static "Budget.Call timeout names the call ($msgAuto | $msgScroll)" (
  $msgAuto -like "UIA_ERROR: $([PcScroll.PcUiaScroll]::CallAutoTarget) call did not return within $CHECK_CAP_MS ms" -and
  $msgScroll -like "UIA_ERROR: $([PcScroll.PcUiaScroll]::CallScrollVertical) call did not return within $CHECK_CAP_MS ms" -and
  $msgAuto -ne $msgScroll)

# ---- 8. Walk / Read are bounded per call (uia-walk.cs); read-only, no input ----
$NP = [Reflection.BindingFlags]'Static,NonPublic,Public'
$host1 = Get-Content -Raw (Join-Path $worker 'host.ps1')
Assert-Static 'host.ps1 no longer carries Walk/Read/RunTimed (moved to uia-walk.cs)' (
  $uia -notmatch 'List<Node> Walk\(' -and $uia -notmatch 'static void Read\(' -and $uia -notmatch 'bool RunTimed\(' -and
  $uia -match 'public static partial class PcUia' -and $walkSrc -match 'public static partial class PcUia')
Assert-Static 'host.ps1 compiles uia-walk.cs into the PcUia Add-Type' ($host1 -match "UIA_WALK_SRC = Join-Path \`$PSScriptRoot 'uia-walk\.cs'" -and
  $host1 -match '\$script:UIA_SRC \+ \[IO\.File\]::ReadAllText\(\$script:UIA_WALK_SRC\)')
Assert-Static 'uia-walk.cs has no using directives' ($walkSrc -notmatch '(?m)^\s*using\s+[A-Za-z.]+;')
Assert-Static 'Walk runs GetUpdatedCache and FindAll through the lane with the time left' (
  ([regex]::Matches($walkSrc, 'lane\.Run\(')).Count -ge 2 -and ([regex]::Matches($walkSrc, 'Left\(sw, budgetMs\)')).Count -ge 2 -and
  $walkSrc -match 'GetUpdatedCache\(req\)' -and $walkSrc -match 'parent\.FindAll\(')
Assert-Static 'get_value Read is bounded by timeout_ms' ($uia -match 'Read\(e, r, maxChars, timeoutMs\)' -and $walkSrc -match 'RunRead\(read, waitMs\)' -and
  $walkSrc -match 'int waitMs = System\.Math\.Max\(RunTimedFloorMs, timeoutMs\);')
# behaviour: a lane call that overruns is given up within its wait, the next call gets a fresh thread
$laneType = [PcUia].GetNestedType('Lane', [Reflection.BindingFlags]'NonPublic')
$lane = [Activator]::CreateInstance($laneType, $true)
$LANE_WAIT_MS = 100
$swLane = [Diagnostics.Stopwatch]::StartNew()
$stuck = $laneType.GetMethod('Run').Invoke($lane, [object[]]@([PcCheckSleep]::Sleep($CHECK_STUCK_MS), [int]$LANE_WAIT_MS))
$stuckMs = $swLane.ElapsedMilliseconds
$after = $laneType.GetMethod('Run').Invoke($lane, [object[]]@([PcCheckSleep]::Sleep(0), [int]$LANE_WAIT_MS))
$zero = $laneType.GetMethod('Run').Invoke($lane, [object[]]@([PcCheckSleep]::Sleep(0), [int]0))
$lane.Dispose()
Assert-Static "Lane: stuck call given up in time ($stuckMs ms), next call runs, no time left = not started" (
  $stuck -eq $false -and $stuckMs -lt $CHECK_STUCK_MS -and $after -eq $true -and $zero -eq $false)
$readMsg = try { [void][PcUia].GetMethod('ReadBounded', $NP).Invoke($null, [object[]]@([PcCheckSleep]::Sleep($CHECK_STUCK_MS), [int]$CHECK_CAP_MS)); 'returned' }
           catch { $ex = $_.Exception; while ($ex.InnerException) { $ex = $ex.InnerException }; $ex.Message }
Assert-Static "get_value overrun => UIA_TIMEOUT ($readMsg)" ($readMsg -like 'UIA_TIMEOUT:*')
# a walk with no time left starts no UIA call at all and reports truncated + timeout (desktop root, read-only)
$deskRoot = [System.Windows.Automation.AutomationElement]::RootElement
$fz = [PcUia]::Find($deskRoot, 'pc-control-check-no-such-name', '', '', '', '', 1, 1, 10, 0, $false)
$tz = [PcUia]::Tree($deskRoot, 1, 10, 0, $false, $false)
Assert-Static 'ui_find / ui_tree with no time left: truncated + timeout, nothing scanned' (
  $fz['truncated'] -and $fz['timeout'] -and $fz['scanned'] -eq 0 -and $tz['truncated'] -and $tz['timeout'] -and $tz['count'] -eq 0)
# ---- 9. ui_text (scroll_until text_contains) is read-only and budget-bounded ----
$inputOps = ($assign | Where-Object { $_.Left.Extent.Text -eq '$INPUT_OPS' } | Select-Object -First 1).Right.Extent.Text
$textCode = @($textSrc -split "`r?`n" | Where-Object { $_ -notmatch '^\s*//' })
Assert-Static 'ui_text is not an input op and uia-text.cs sends no input' ($inputOps -notmatch 'ui_text' -and
  ($textCode -join "`n") -notmatch 'PcNative|SendInput|\.Scroll|SetValue|Invoke\(|Select\(|SetFocus' -and $host1 -match "'ui_text' \{ Ensure-Uia; return Ui-Text")
# a UIA call is allowed on a b.Call( line, or inside a multi-line b.Call(name, () => { ... }, cap, reserve) lambda
$unbounded = @(); $inCall = $false
foreach ($ln in $textCode) {
  if ($ln -match '\bb\.Call\(' -and $ln -match '\{\s*$') { $inCall = $true; continue }
  if ($inCall) { if ($ln -match '^\s*\},') { $inCall = $false }; continue }
  if ($ln -notmatch '\bb\.Call\(' -and $ln -match '\b(GetVisibleRanges|FindText|GetBoundingRectangles|GetText|TryGetCurrentPattern|PcUia\.Walk|PcUia\.Cached)\(') { $unbounded += $ln.Trim() }
}
Assert-Static "uia-text.cs makes no UIA range/pattern call outside Budget.Call ($($unbounded -join ' | '))" ($unbounded.Count -eq 0)
Assert-Static 'host.ps1 compiles uia-text.cs after uia-scroll.cs' ($host1 -match '\[IO\.File\]::ReadAllText\(\$script:UIA_SCROLL_SRC\) \+ \[IO\.File\]::ReadAllText\(\$script:UIA_TEXT_SRC\)')
$tok = [PcUia]::Tree($deskRoot, 0, 1, 5000, $false, $false)
Assert-Static 'ui_tree within budget: no timeout flag' ($tok['count'] -eq 1 -and -not $tok.ContainsKey('timeout') -and -not $tok['truncated'])

# ---- 10. abandoned readers are capped (uia-walk.cs); read-only, no input ----
Assert-Static 'abandoned-reader count uses Interlocked, cap and text are constants' (
  $walkSrc -match 'internal const int MAX_ABANDONED_READERS = \d+;' -and $walkSrc -match 'Interlocked\.Increment\(ref abandonedReaders\)' -and
  $walkSrc -match 'Interlocked\.Decrement\(ref abandonedReaders\)' -and $walkSrc -match 'const string SaturatedTemplate = "[^"]*persistently unresponsive' -and
  $walkSrc -match 'if \(ms <= 0 \|\| Saturated\(\)\) return false;' -and $walkSrc -match 'if \(Saturated\(\)\) throw' -and $walkSrc -match 'RunRead\(read, waitMs\)')
# internal members: read by reflection
$CAP = [int][PcUia].GetField('MAX_ABANDONED_READERS', $NP).GetValue($null)
$pendingFn = [PcUia].GetMethod('AbandonedReaders', $NP)
function Pending { [int]$pendingFn.Invoke($null, $null) }
$DRAIN_MAX_MS = 10000
$DRAIN_POLL_MS = 50
function Wait-Drained {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ((Pending) -gt 0 -and $sw.ElapsedMilliseconds -lt $DRAIN_MAX_MS) { Start-Sleep -Milliseconds $DRAIN_POLL_MS }
  Pending
}
function Read-Msg([int]$sleepMs) {
  try { [void][PcUia].GetMethod('ReadBounded', $NP).Invoke($null, [object[]]@([PcCheckSleep]::Sleep($sleepMs), [int]$CHECK_CAP_MS)); 'returned' }
  catch { $ex = $_.Exception; while ($ex.InnerException) { $ex = $ex.InnerException }; $ex.Message }
}
$start = Wait-Drained
$stuckMsgs = @(1..$CAP | ForEach-Object { Read-Msg $CHECK_STUCK_MS })
$atCap = Pending
$swSat = [Diagnostics.Stopwatch]::StartNew()
$satMsg = Read-Msg 0
$satReadMs = $swSat.ElapsedMilliseconds
$fs = [PcUia]::Find($deskRoot, 'pc-control-check-no-such-name', '', '', '', '', 1, 1, 10, $CHECK_BUDGET_MS, $false)
$ts = [PcUia]::Tree($deskRoot, 1, 10, $CHECK_BUDGET_MS, $false, $false)
$satWalkMs = $swSat.ElapsedMilliseconds - $satReadMs
$drained = Wait-Drained
$okMsg = Read-Msg 0
$tAfter = [PcUia]::Tree($deskRoot, 0, 1, $CHECK_BUDGET_MS, $false, $false)
Assert-Static "reader cap: $CAP stuck reads counted ($start -> $atCap)" ($start -eq 0 -and $atCap -eq $CAP -and
  @($stuckMsgs | Where-Object { $_ -like 'UIA_TIMEOUT: get_value did not return*' }).Count -eq $CAP)
Assert-Static "reader cap: get_value fails fast ($satReadMs ms): $satMsg" ($satMsg -like 'UIA_TIMEOUT:*persistently unresponsive*' -and $satReadMs -lt $CHECK_CAP_MS)
Assert-Static "reader cap: ui_find / ui_tree start no read, truncated + timeout ($satWalkMs ms): $($fs['hint'])" (
  $fs['truncated'] -and $fs['timeout'] -and $fs['scanned'] -eq 0 -and $fs['hint'] -like '*persistently unresponsive*' -and
  $ts['truncated'] -and $ts['timeout'] -and $ts['count'] -eq 0 -and $ts['hint'] -like '*persistently unresponsive*' -and $satWalkMs -lt $CHECK_CAP_MS)
Assert-Static "reader cap: count drains when the stuck calls return ($drained), reads work again" ($drained -eq 0 -and $okMsg -eq 'returned' -and
  $tAfter['count'] -eq 1 -and -not $tAfter.ContainsKey('timeout'))

if ($failed) { Write-Output "FAILED: $failed"; exit 1 }
Write-Output 'ALL OK'
