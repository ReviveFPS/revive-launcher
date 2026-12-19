# Builds the placeholder app icon (assets\icon.png and assets\icon.ico) from the "R" of the Revive wordmark
# (packages\ui\assets\logo_main.png) on a rounded navy square. Replace with a real square mark when there is one.
#
#   powershell -ExecutionPolicy Bypass -File scripts\make-icon.ps1

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$app = Split-Path -Parent $PSScriptRoot
$logoPath = Join-Path $app '..\..\packages\ui\assets\logo_main.png'
$assets = Join-Path $app 'assets'
New-Item -ItemType Directory -Force -Path $assets | Out-Null

# The R's solid strokes span x 105-329 and y 198-421 of the 1600 x 600 logo; the E starts at x 366.
# Keep only solid pixels (the logo's own glow would show as a box once cropped) and add a soft glow here.
$crop = New-Object System.Drawing.Rectangle 101, 194, 231, 232
$logoFull = New-Object System.Drawing.Bitmap $logoPath
$mask = New-Object System.Drawing.Bitmap $crop.Width, $crop.Height, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
for ($y = 0; $y -lt $crop.Height; $y++) {
    for ($x = 0; $x -lt $crop.Width; $x++) {
        $a = $logoFull.GetPixel($crop.X + $x, $crop.Y + $y).A
        $alpha = [Math]::Min(255, [Math]::Max(0, [int](($a - 170) * 255 / 85)))
        $mask.SetPixel($x, $y, [System.Drawing.Color]::FromArgb($alpha, 255, 255, 255))
    }
}
$logoFull.Dispose()

function Draw-Mask($g, $rect, [float]$opacity) {
    $cm = New-Object System.Drawing.Imaging.ColorMatrix
    $cm.Matrix33 = $opacity
    $ia = New-Object System.Drawing.Imaging.ImageAttributes
    $ia.SetColorMatrix($cm)
    $dest = New-Object System.Drawing.Rectangle ([int]$rect.X), ([int]$rect.Y), ([int]$rect.Width), ([int]$rect.Height)
    $g.DrawImage($mask, $dest, 0, 0, $mask.Width, $mask.Height, [System.Drawing.GraphicsUnit]::Pixel, $ia)
}

function New-Icon([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.InterpolationMode = 'HighQualityBicubic'
    $g.PixelOffsetMode = 'HighQuality'
    $g.Clear([System.Drawing.Color]::Transparent)

    # Rounded square, navy gradient.
    $r = [Math]::Max(2, [int]($size * 0.22))
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = 2 * $r
    $m = [Math]::Max(0, [int]($size * 0.02))
    $s = $size - 2 * $m - 1
    $path.AddArc($m, $m, $d, $d, 180, 90)
    $path.AddArc($m + $s - $d, $m, $d, $d, 270, 90)
    $path.AddArc($m + $s - $d, $m + $s - $d, $d, $d, 0, 90)
    $path.AddArc($m, $m + $s - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point 0, $size), ([System.Drawing.ColorTranslator]::FromHtml('#14223a')), ([System.Drawing.ColorTranslator]::FromHtml('#060a12'))
    $g.FillPath($bg, $path)

    # Warm glow low in the square (the site's orange accent).
    $g.SetClip($path)
    $glow = New-Object System.Drawing.Drawing2D.GraphicsPath
    $glow.AddEllipse([int](-$size * 0.2), [int]($size * 0.55), [int]($size * 1.4), [int]($size * 0.9))
    $pgb = New-Object System.Drawing.Drawing2D.PathGradientBrush $glow
    $pgb.CenterColor = [System.Drawing.Color]::FromArgb(110, 255, 132, 0)
    $pgb.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 255, 132, 0))
    $g.FillPath($pgb, $glow)

    # The R, centered, about 56% of the height, with a soft glow: the mask drawn faintly at small offsets in a circle.
    $h = $size * 0.56
    $w = $h * $crop.Width / $crop.Height
    $x0 = ($size - $w) / 2
    $y0 = ($size - $h) / 2 - $size * 0.01
    if ($size -ge 48) {
        foreach ($radius in 0.012, 0.024, 0.038) {
            for ($angle = 0; $angle -lt 360; $angle += 30) {
                $dx = [Math]::Cos($angle * [Math]::PI / 180) * $size * $radius
                $dy = [Math]::Sin($angle * [Math]::PI / 180) * $size * $radius
                Draw-Mask $g (New-Object System.Drawing.RectangleF ($x0 + $dx), ($y0 + $dy), $w, $h) 0.03
            }
        }
    }
    Draw-Mask $g (New-Object System.Drawing.RectangleF $x0, $y0, $w, $h) 1.0
    $g.ResetClip()

    $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(40, 255, 255, 255)), ([Math]::Max(1, $size / 128))
    $g.DrawPath($pen, $path)

    $g.Dispose()
    return $bmp
}

function Get-PngBytes($bmp) {
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    return $ms.ToArray()
}

$big = New-Icon 256
$big.Save((Join-Path $assets 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$big.Dispose()

# .ico with PNG-compressed images (Windows Vista and later).
$sizes = 16, 24, 32, 48, 64, 128, 256
$images = foreach ($sz in $sizes) { $b = New-Icon $sz; , (Get-PngBytes $b); $b.Dispose() }
$fs = [System.IO.File]::Create((Join-Path $assets 'icon.ico'))
$bw = New-Object System.IO.BinaryWriter $fs
$bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $sz = $sizes[$i]; $data = $images[$i]
    $dim = if ($sz -ge 256) { 0 } else { $sz }
    $bw.Write([Byte]$dim); $bw.Write([Byte]$dim); $bw.Write([Byte]0); $bw.Write([Byte]0)
    $bw.Write([UInt16]1); $bw.Write([UInt16]32); $bw.Write([UInt32]$data.Length); $bw.Write([UInt32]$offset)
    $offset += $data.Length
}
foreach ($data in $images) { $bw.Write([byte[]]$data) }
$bw.Close()
Write-Host "Wrote $assets\icon.png and icon.ico ($($sizes -join ', ') px)"
