# 用本机 Word/WPS COM 把文档真实排版（每段页码/纵坐标）导出为 JSON，
# 作为 DOCX 渲染引擎的对照基准（oracle）。仅诊断用，不参与构建。
param(
  [Parameter(Mandatory = $true)][string]$DocPath,
  [Parameter(Mandatory = $true)][string]$OutPath,
  [string]$App = "Word"
)

$ErrorActionPreference = "Stop"
$progId = if ($App -eq "WPS") { "KWPS.Application" } else { "Word.Application" }
$word = New-Object -ComObject $progId
$word.Visible = $false
try {
  $doc = $word.Documents.Open($DocPath, $false, $true) # confirmConversions=false, readOnly=true
  $doc.Repaginate()
  $pages = $doc.ComputeStatistics(2) # wdStatisticPages
  $items = New-Object System.Collections.Generic.List[object]
  $bodyIndex = 0
  foreach ($para in $doc.Paragraphs) {
    $r = $para.Range
    $inTable = $r.Information(12) # wdWithInTable
    if ($inTable) { continue }
    $start = $r.Duplicate
    $start.Collapse(1) # wdCollapseStart
    $page = $start.Information(1)  # wdActiveEndAdjustedPageNumber
    $y = $start.Information(6)     # wdVerticalPositionRelativeToPage (points)
    $text = $r.Text -replace "[`r`n`a]+$", ""
    if ($text.Length -gt 24) { $text = $text.Substring(0, 24) }
    $items.Add([pscustomobject]@{
      i = $bodyIndex
      page = $page
      y = [math]::Round($y, 1)
      text = $text
    })
    $bodyIndex += 1
  }
  [pscustomobject]@{
    app = $App
    version = $word.Version
    doc = $DocPath
    pages = $pages
    paragraphs = $items
  } | ConvertTo-Json -Depth 4 | Out-File -FilePath $OutPath -Encoding utf8
  Write-Output ("OK pages=" + $pages + " paras=" + $bodyIndex)
  $doc.Close($false)
} finally {
  $word.Quit()
}
