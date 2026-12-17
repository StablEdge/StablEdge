# pc-control overlay process: compiles overlay-*.cs and runs the WinForms message loop.
# Started by the worker (overlay-client.mjs), separate from host.ps1 so the overlay keeps animating and
# receiving control-bar clicks / hotkeys while the input host is busy. KEEP THIS FILE PURE ASCII.
# stdin/stdout are NDJSON with the worker; all text arrives as \uXXXX escapes, so ASCII console I/O suffices.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

# source files and the order they are compiled in (one Add-Type, one assembly); tests/check-host.ps1 reuses this list
$script:OVERLAY_SOURCES = @('overlay-native.cs', 'overlay-layer.cs', 'overlay-edge.cs', 'overlay-tip.cs', 'overlay-bar.cs', 'overlay-cursor.cs', 'overlay-follow.cs', 'overlay-app.cs')
$script:OVERLAY_ASSEMBLIES = @('System.Drawing', 'System.Windows.Forms', 'System.Web.Extensions',
                               'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase')

# passed to Add-Type -Path together: one compilation, so each file keeps its own using directives
function Overlay-Paths {
  return @($script:OVERLAY_SOURCES | ForEach-Object { Join-Path $PSScriptRoot $_ })
}

function Overlay-References {
  Add-Type -AssemblyName $script:OVERLAY_ASSEMBLIES
  $names = $script:OVERLAY_ASSEMBLIES
  return @([AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $names -contains $_.GetName().Name } |
           ForEach-Object { $_.Location } | Select-Object -Unique)
}

# dot-sourced by the tests only to reuse the compile recipe; the worker runs this file directly
if ($MyInvocation.InvocationName -eq '.') { return }

Add-Type -ReferencedAssemblies (Overlay-References) -Path (Overlay-Paths)
[PcOverlay.App]::Run()
