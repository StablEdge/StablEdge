# pc-control host: scroll ops (pc.scroll = mouse wheel, pc.ui_scroll = UIA ScrollPattern).
# Dot-sourced by host.ps1, so it shares its scope (PcNative, PcUia, Num, Uia-Root, Find-Window).
# KEEP THIS FILE PURE ASCII (Windows PowerShell 5.1 reads BOM-less files as ANSI).
# FAILSAFE: Assert-NotParked below is the ONLY implementation of the parked-mouse check. Invoke-Cmd (host.ps1)
# calls it before dispatching any input op (scroll is in $INPUT_OPS, ui_scroll asks Ui-Scroll-Mutating), and
# smooth wheel scrolling re-checks it between its events. host.ps1 dot-sources this file before Invoke-Cmd
# can run, so the function is always defined there; tests/check-host.ps1 asserts both call sites exist.

# PAUSE/STOP: Assert-NotHalted is called right next to every Assert-NotParked call site (it never replaces it),
# and PcNative.Send re-checks the same flag before every press/move/wheel event (see PcHalt in halt-native.cs).

$script:UIA_SCROLL_SRC = Join-Path $PSScriptRoot 'uia-scroll.cs'
$script:UIA_TEXT_SRC = Join-Path $PSScriptRoot 'uia-text.cs'

# ---- pause/stop flag (written by the worker; MUST match overlay-constants.mjs HALT_ENV) ----
$script:HALT_ENV = 'PC_CONTROL_HALT_FILE'
[PcHalt]::HaltFile = [Environment]::GetEnvironmentVariable($script:HALT_ENV)

# ---- mouse wheel (pc.scroll) ----
$script:WHEEL_DELTA = 120                       # one notch (Win32 WHEEL_DELTA)
$script:WHEEL_MAX_AMOUNT = 50                   # notches per call
$script:WHEEL_MAX_DELTA = $script:WHEEL_MAX_AMOUNT * $script:WHEEL_DELTA
$script:WHEEL_SMOOTH_DEFAULT_STEPS = 8
$script:WHEEL_SMOOTH_MAX_STEPS = 60
$script:WHEEL_SMOOTH_INTERVAL_MS = 15
$script:WHEEL_MOVE_MS = 60
$script:WHEEL_SCROLLED_DECIMALS = 3
# FAILSAFE corner: primary screen (0,0)..(1,1) inclusive (single definition, used by Assert-NotParked)
$script:FAILSAFE_CORNER_MIN = 0
$script:FAILSAFE_CORNER_MAX = 1
$script:FAILSAFE_MESSAGE = 'FAILSAFE: mouse is parked at the top-left corner of the primary screen; input refused until it is moved away'

# ---- UIA ScrollPattern (pc.ui_scroll); string values must match PcUiaScroll consts in uia-scroll.cs ----
$script:UI_SCROLL_ACTION_GET = 'get'
$script:UI_SCROLL_ACTION_SCROLL = 'scroll'
$script:UI_SCROLL_ACTION_SET_PERCENT = 'set_percent'
$script:UI_SCROLL_ACTIONS = @($script:UI_SCROLL_ACTION_GET, $script:UI_SCROLL_ACTION_SCROLL, $script:UI_SCROLL_ACTION_SET_PERCENT)
$script:UI_SCROLL_DEFAULT_ACTION = $script:UI_SCROLL_ACTION_GET
$script:UI_SCROLL_DIRECTIONS = @('up', 'down', 'left', 'right')
$script:UI_SCROLL_DEFAULT_DIRECTION = 'down'
$script:UI_SCROLL_UNITS = @('line', 'page')
$script:UI_SCROLL_DEFAULT_UNIT = 'page'
$script:UI_SCROLL_DEFAULT_AMOUNT = 1
$script:UI_SCROLL_MAX_AMOUNT = 50
$script:UI_SCROLL_PERCENT_MIN = 0
$script:UI_SCROLL_PERCENT_MAX = 100
$script:UI_SCROLL_MAX_INDEX = 200
$script:UI_SCROLL_FIND_MAX_DEPTH = 40
$script:UI_SCROLL_FIND_MAX_NODES = 6000
$script:UI_SCROLL_FIND_TIMEOUT_MS = 8000
$script:UI_SCROLL_SELECTOR_KEYS = @('name', 'name_contains', 'automation_id', 'type', 'class')
# whole-call budget (budget_ms). MUST equal uia-scroll.cs PcUiaScroll.BudgetMinMs / BudgetDefaultMs /
# ScrollBudgetMs and scroll-until.mjs UI_SCROLL_BUDGET_MIN_MS / UI_SCROLL_BUDGET_MAX_MS
$script:UI_SCROLL_BUDGET_MIN_MS = 500
$script:UI_SCROLL_BUDGET_DEFAULT_MS = 15000
$script:UI_SCROLL_BUDGET_MAX_MS = 15000
# ---- ui_text (visible text search, read-only; used by scroll_until text_contains). MUST equal uia-text.cs
# PcUiaText.TextMaxChars / BudgetMinMs / BudgetMaxMs and text-match.mjs TEXT_CONTAINS_MAX_CHARS / FIND_*_TIMEOUT_MS
$script:UI_TEXT_MAX_CHARS = 200
$script:UI_TEXT_BUDGET_MIN_MS = 500
$script:UI_TEXT_BUDGET_MAX_MS = 5000

function Test-Number($v) {
  return ($v -is [int]) -or ($v -is [long]) -or ($v -is [double]) -or ($v -is [decimal])
}

function Test-Integer($v) {
  return (Test-Number $v) -and ([double]$v -eq [Math]::Truncate([double]$v))
}

# user parks the mouse in the top-left corner of the primary screen => refuse all input
function Assert-NotParked {
  $p = New-Object PcNative+POINT; [void][PcNative]::GetCursorPos([ref]$p)
  if ($p.X -le $script:FAILSAFE_CORNER_MAX -and $p.Y -le $script:FAILSAFE_CORNER_MAX -and
      $p.X -ge $script:FAILSAFE_CORNER_MIN -and $p.Y -ge $script:FAILSAFE_CORNER_MIN) {
    throw $script:FAILSAFE_MESSAGE
  }
}

# user paused/stopped from the control bar or hotkey => refuse input (USER_PAUSED / USER_STOPPED)
function Assert-NotHalted { [PcHalt]::CheckHalt() }

# total wheel delta from amount (notches) or delta (raw units); exactly one must be given
function Wheel-Delta($a) {
  $hasAmount = $null -ne $a.amount; $hasDelta = $null -ne $a.delta
  if ($hasAmount -and $hasDelta) { throw 'BAD_ARGS: give either amount (notches) or delta (raw wheel units), not both' }
  if (-not $hasAmount -and -not $hasDelta) { throw 'BAD_ARGS: amount (notches) or delta (raw wheel units) is required' }
  if ($hasAmount) {
    if (-not (Test-Number $a.amount)) { throw 'BAD_ARGS: amount must be a number' }
    if ([Math]::Abs([double]$a.amount) -gt $script:WHEEL_MAX_AMOUNT) { throw "BAD_ARGS: |amount| must be <= $($script:WHEEL_MAX_AMOUNT)" }
    $d = [int][Math]::Round([double]$a.amount * $script:WHEEL_DELTA)
  } else {
    if (-not (Test-Integer $a.delta)) { throw 'BAD_ARGS: delta must be an integer' }
    if ([Math]::Abs([double]$a.delta) -gt $script:WHEEL_MAX_DELTA) { throw "BAD_ARGS: |delta| must be <= $($script:WHEEL_MAX_DELTA)" }
    $d = [int]$a.delta
  }
  if ($d -eq 0) { throw 'BAD_ARGS: scroll amount/delta must not be 0' }
  return $d
}

# type checks only: PowerShell treats 0 -eq $false as true, so never compare smooth to $false
function Wheel-Steps($smooth) {
  if ($null -eq $smooth) { return 1 }
  if ($smooth -is [bool]) { if ($smooth) { return $script:WHEEL_SMOOTH_DEFAULT_STEPS } return 1 }
  if (-not (Test-Integer $smooth) -or [int]$smooth -lt 1 -or [int]$smooth -gt $script:WHEEL_SMOOTH_MAX_STEPS) {
    throw "BAD_ARGS: smooth must be true/false or an integer step count 1..$($script:WHEEL_SMOOTH_MAX_STEPS)"
  }
  return [int]$smooth
}

function Wheel-Point($a) {
  if ($null -eq $a.x -and $null -eq $a.y) { return $null }
  if (-not (Test-Number $a.x) -or -not (Test-Number $a.y)) { throw 'BAD_ARGS: x and y must be given together as numbers' }
  return @([int]$a.x, [int]$a.y)
}

# every argument is validated before the first event, so BAD_ARGS never leaves a partial scroll behind
function Wheel-Scroll($a) {
  $wantSteps = Wheel-Steps $a.smooth
  $pt = Wheel-Point $a
  $total = Wheel-Delta $a
  $steps = [Math]::Min($wantSteps, [Math]::Abs($total))
  $horizontal = [bool]$a.horizontal
  if ($pt) { [PcNative]::Move($pt[0], $pt[1], $script:WHEEL_MOVE_MS) }
  # truncate toward zero so every event has the same sign; the last event carries the remainder
  $base = [int][Math]::Truncate($total / $steps)
  $sent = 0
  for ($i = 0; $i -lt $steps; $i++) {
    if ($i -gt 0) { Start-Sleep -Milliseconds $script:WHEEL_SMOOTH_INTERVAL_MS; Assert-NotParked; Assert-NotHalted }
    $d = if ($i -eq $steps - 1) { $total - $base * ($steps - 1) } else { $base }
    [PcNative]::Wheel($d, $horizontal); $sent++
  }
  return @{ scrolled = [Math]::Round($total / $script:WHEEL_DELTA, $script:WHEEL_SCROLLED_DECIMALS); delta = $total;
            horizontal = $horizontal; events = $sent }
}

function Ui-Scroll-Action($a) {
  if ($null -eq $a.action) { return $script:UI_SCROLL_DEFAULT_ACTION }
  return [string]$a.action
}

# called by Invoke-Cmd before dispatch: everything except the read-only get counts as input
function Ui-Scroll-Mutating($a) { return (Ui-Scroll-Action $a) -ne $script:UI_SCROLL_ACTION_GET }

function Opt-String($v, [string]$name, [string[]]$allowed, [string]$default) {
  if ($null -eq $v) { return $default }
  # C# compares ordinally while -notcontains ignores case: normalize so "DOWN" cannot slip through as "up"
  $s = ([string]$v).ToLowerInvariant()
  if ($allowed -notcontains $s) { throw "BAD_ARGS: $name must be one of $($allowed -join '/')" }
  return $s
}

function Opt-Percent($v, [string]$name) {
  if ($null -eq $v) { return $null }
  if (-not (Test-Number $v) -or [double]$v -lt $script:UI_SCROLL_PERCENT_MIN -or [double]$v -gt $script:UI_SCROLL_PERCENT_MAX) {
    throw "BAD_ARGS: $name must be a number $($script:UI_SCROLL_PERCENT_MIN)..$($script:UI_SCROLL_PERCENT_MAX)"
  }
  return [double]$v
}

function Has-Selector($a) {
  foreach ($k in $script:UI_SCROLL_SELECTOR_KEYS) { if ([string]$a.$k) { return $true } }
  return $false
}

function Ui-Scroll-Target($a) {
  if ($a.ref) { return @{ el = [PcUia]::Get([string]$a.ref); auto = $false } }
  $root = Uia-Root $a
  if (-not (Has-Selector $a)) { return @{ el = $root; auto = $true } }
  $idx = Num $a.index 0
  if ($idx -lt 0 -or $idx -gt $script:UI_SCROLL_MAX_INDEX) { throw "BAD_ARGS: index must be 0..$($script:UI_SCROLL_MAX_INDEX)" }
  $f = [PcUia]::Find($root, [string]$a.name, [string]$a.name_contains, [string]$a.automation_id, [string]$a.type, [string]$a.'class',
                     ($idx + 1), $script:UI_SCROLL_FIND_MAX_DEPTH, $script:UI_SCROLL_FIND_MAX_NODES, $script:UI_SCROLL_FIND_TIMEOUT_MS,
                     [bool]$a.include_offscreen)
  $ms = $f['matches']
  if ($ms.Count -le $idx) { throw "ELEMENT_NOT_FOUND: no element matches the selector (found $($ms.Count), scanned $($f['scanned']), truncated=$($f['truncated']))" }
  return @{ el = [PcUia]::Get([string]$ms[$idx]['ref']); auto = $false }
}

# read-only: not in $INPUT_OPS; validated before the root is resolved or any UIA call is made
function Ui-Text($a) {
  $t = $a.text
  if (-not ($t -is [string]) -or -not $t.Trim() -or $t.Length -gt $script:UI_TEXT_MAX_CHARS) {
    throw "BAD_ARGS: text must be a non-blank string of at most $($script:UI_TEXT_MAX_CHARS) chars"
  }
  if (-not (Test-Integer $a.budget_ms) -or [double]$a.budget_ms -lt $script:UI_TEXT_BUDGET_MIN_MS -or
      [double]$a.budget_ms -gt $script:UI_TEXT_BUDGET_MAX_MS) {
    throw "BAD_ARGS: budget_ms must be an integer $($script:UI_TEXT_BUDGET_MIN_MS)..$($script:UI_TEXT_BUDGET_MAX_MS)"
  }
  return [PcScroll.PcUiaText]::Find((Uia-Root $a), $t, [int]$a.budget_ms)
}

function Ui-Scroll($a) {
  $act = Opt-String (Ui-Scroll-Action $a) 'action' $script:UI_SCROLL_ACTIONS $script:UI_SCROLL_DEFAULT_ACTION
  $dir = Opt-String $a.direction 'direction' $script:UI_SCROLL_DIRECTIONS $script:UI_SCROLL_DEFAULT_DIRECTION
  $unit = Opt-String $a.unit 'unit' $script:UI_SCROLL_UNITS $script:UI_SCROLL_DEFAULT_UNIT
  $amount = $script:UI_SCROLL_DEFAULT_AMOUNT
  if ($null -ne $a.amount) {
    if (-not (Test-Integer $a.amount) -or [int]$a.amount -lt 1 -or [int]$a.amount -gt $script:UI_SCROLL_MAX_AMOUNT) {
      throw "BAD_ARGS: amount must be an integer 1..$($script:UI_SCROLL_MAX_AMOUNT)"
    }
    $amount = [int]$a.amount
  }
  # type checks only (never compare to $false): 0, false and strings are all rejected before any input
  $budget = $script:UI_SCROLL_BUDGET_DEFAULT_MS
  if ($null -ne $a.budget_ms) {
    if (-not (Test-Integer $a.budget_ms) -or [double]$a.budget_ms -lt $script:UI_SCROLL_BUDGET_MIN_MS -or
        [double]$a.budget_ms -gt $script:UI_SCROLL_BUDGET_MAX_MS) {
      throw "BAD_ARGS: budget_ms must be an integer $($script:UI_SCROLL_BUDGET_MIN_MS)..$($script:UI_SCROLL_BUDGET_MAX_MS)"
    }
    $budget = [int]$a.budget_ms
  }
  $v = Opt-Percent $a.vertical_percent 'vertical_percent'
  $h = Opt-Percent $a.horizontal_percent 'horizontal_percent'
  if ($act -eq $script:UI_SCROLL_ACTION_SET_PERCENT -and $null -eq $v -and $null -eq $h) {
    throw 'BAD_ARGS: set_percent needs vertical_percent and/or horizontal_percent'
  }
  $t = Ui-Scroll-Target $a
  $hasV = $null -ne $v; $hasH = $null -ne $h
  $vv = if ($hasV) { $v } else { 0.0 }; $hh = if ($hasH) { $h } else { 0.0 }
  return [PcScroll.PcUiaScroll]::Run($t.el, $t.auto, $act, $dir, $unit, $amount, $hasV, $vv, $hasH, $hh, $budget)
}
