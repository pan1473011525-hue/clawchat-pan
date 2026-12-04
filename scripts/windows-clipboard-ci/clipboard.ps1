param([Parameter(Mandatory=$true)][ValidateSet('bitmap','file','files','html-image','text')][string]$Kind,[Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
[System.IO.Directory]::CreateDirectory($Directory) | Out-Null
function New-Png([string]$name,[int]$w,[int]$h,[System.Drawing.Color]$color) {
  $dst = Join-Path $Directory $name
  $bitmap = New-Object System.Drawing.Bitmap $w,$h
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try { $graphics.Clear($color); $bitmap.Save($dst,[System.Drawing.Imaging.ImageFormat]::Png) } finally { $graphics.Dispose(); $bitmap.Dispose() }
  return $dst
}
$a = New-Png 'orange screenshot.png' 13 9 ([System.Drawing.Color]::FromArgb(255,240,112,24))
$b = New-Png 'blue photo.png' 7 11 ([System.Drawing.Color]::FromArgb(255,24,112,240))
$obj = New-Object System.Windows.Forms.DataObject
switch ($Kind) {
  'bitmap' { $bmp = [System.Drawing.Bitmap]::FromFile($a); $obj.SetImage($bmp) }
  { $_ -in 'file','files' } { $paths = New-Object System.Collections.Specialized.StringCollection; [void]$paths.Add($a); if ($Kind -eq 'files') { [void]$paths.Add($b) }; $obj.SetFileDropList($paths) }
  'html-image' {
    $png = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($b))
    $before = '<html><body><!--StartFragment-->'; $after = '<!--EndFragment--></body></html>'
    $fragment = '<img src="data:image/png;base64,' + $png + '">'
    $format = "Version:1.0`r`nStartHTML:{0:D10}`r`nEndHTML:{1:D10}`r`nStartFragment:{2:D10}`r`nEndFragment:{3:D10}`r`n"
    $s = [Text.Encoding]::UTF8.GetByteCount(($format -f 0,0,0,0)); $f = $s + $before.Length; $e = $f + $fragment.Length
    $html = ($format -f $s,($e + $after.Length),$f,$e) + $before + $fragment + $after
    $obj.SetData([System.Windows.Forms.DataFormats]::Html,$false,$html)
  }
  'text' { $obj.SetData([System.Windows.Forms.DataFormats]::UnicodeText,$false,'clipboard-text-084') }
}
try { [System.Windows.Forms.Clipboard]::SetDataObject($obj,$true,20,100); $actual=[System.Windows.Forms.Clipboard]::GetDataObject(); Write-Output (($actual.GetFormats($false)) -join ',') } finally { if ($bmp) { $bmp.Dispose() } }
