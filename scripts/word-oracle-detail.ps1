# 抽段落级排版明细（行距规则/段前后/字号/起始行号页码/纵坐标），用于反推 WPS 行高模型。
param(
  [Parameter(Mandatory = $true)][string]$DocPath,
  [Parameter(Mandatory = $true)][string]$OutPath,
  [int]$MaxParas = 120
)

$ErrorActionPreference = "Stop"
$word = New-Object -ComObject KWPS.Application
$word.Visible = $false
try {
  $doc = $word.Documents.Open($DocPath, $false, $true)
  $doc.Repaginate()
  $items = New-Object System.Collections.Generic.List[object]
  $i = 0
  foreach ($para in $doc.Paragraphs) {
    if ($i -ge $MaxParas) { break }
    $r = $para.Range
    if ($r.Information(12)) { continue } # 跳过表格
    $start = $r.Duplicate; $start.Collapse(1)
    $end = $r.Duplicate; $end.Collapse(0)
    $fmt = $para.Format
    $text = $r.Text -replace "[`r`n`a]+$", ""
    if ($text.Length -gt 16) { $text = $text.Substring(0, 16) }
    $items.Add([pscustomobject]@{
      i = $i
      page = $start.Information(1)
      y = [math]::Round($start.Information(6), 2)
      lineStart = $start.Information(10) # wdFirstCharacterLineNumber
      lineEnd = $end.Information(10)
      rule = $fmt.LineSpacingRule    # 0 single 1 1.5x 2 double 3 atLeast 4 exact 5 multiple
      spacing = [math]::Round($fmt.LineSpacing, 2)
      before = [math]::Round($fmt.SpaceBefore, 2)
      after = [math]::Round($fmt.SpaceAfter, 2)
      fontPt = $r.Font.Size
      font = $r.Font.Name
      eaFont = $r.Font.NameFarEast
      text = $text
    })
    $i += 1
  }
  $items | ConvertTo-Json -Depth 3 | Out-File -FilePath $OutPath -Encoding utf8
  Write-Output ("OK paras=" + $i)
  $doc.Close($false)
} finally {
  $word.Quit()
}
