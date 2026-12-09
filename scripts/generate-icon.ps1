$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$buildDir = Join-Path $root 'build'
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null

function New-VeloIconBitmap([int]$size) {
    $bmp = [System.Drawing.Bitmap]::new($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.Clear([System.Drawing.Color]::Transparent)

    $pad = [single]($size * 0.0625)
    $w = [single]($size - $pad * 2)
    $r = [single]($size * 0.25)
    $diam = [single]($r * 2)
    $end = [single]($pad + $w)
    $glossY = [single]($pad + $w * 0.58)

    $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $path.AddArc($pad, $pad, $diam, $diam, 180, 90)
    $path.AddArc([single]($end - $diam), $pad, $diam, $diam, 270, 90)
    $path.AddArc([single]($end - $diam), [single]($end - $diam), $diam, $diam, 0, 90)
    $path.AddArc($pad, [single]($end - $diam), $diam, $diam, 90, 90)
    $path.CloseFigure()

    # Gradiente Indigo -> Violet -> Cyan
    $p1 = [System.Drawing.PointF]::new($pad, $pad)
    $p2 = [System.Drawing.PointF]::new($end, $end)
    $gradBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
        $p1,
        $p2,
        [System.Drawing.Color]::FromArgb(255, 99, 102, 241),
        [System.Drawing.Color]::FromArgb(255, 6, 182, 212)
    )
    $blend = [System.Drawing.Drawing2D.ColorBlend]::new(3)
    $blend.Colors = [System.Drawing.Color[]]@(
        [System.Drawing.Color]::FromArgb(255, 99, 102, 241),
        [System.Drawing.Color]::FromArgb(255, 139, 92, 246),
        [System.Drawing.Color]::FromArgb(255, 6, 182, 212)
    )
    $blend.Positions = [single[]]@(0.0, 0.5, 1.0)
    $gradBrush.InterpolationColors = $blend
    $g.FillPath($gradBrush, $path)

    # Brilho superior suave sem emenda (ocupa toda a altura com transparência na metade inferior)
    $g1 = [System.Drawing.PointF]::new($pad, $pad)
    $g2 = [System.Drawing.PointF]::new($pad, $end)
    $glossBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
        $g1,
        $g2,
        [System.Drawing.Color]::FromArgb(72, 255, 255, 255),
        [System.Drawing.Color]::FromArgb(0, 255, 255, 255)
    )
    $gBlend = [System.Drawing.Drawing2D.ColorBlend]::new(3)
    $gBlend.Colors = [System.Drawing.Color[]]@(
        [System.Drawing.Color]::FromArgb(76, 255, 255, 255),
        [System.Drawing.Color]::FromArgb(0, 255, 255, 255),
        [System.Drawing.Color]::FromArgb(0, 255, 255, 255)
    )
    $gBlend.Positions = [single[]]@(0.0, 0.55, 1.0)
    $glossBrush.InterpolationColors = $gBlend
    $g.FillPath($glossBrush, $path)

    # Seta de download branca
    $stroke = [Math]::Max([single]1.6, [single]($size * 0.075))
    $pen = [System.Drawing.Pen]::new([System.Drawing.Color]::White, $stroke)
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round

    $cx = [single]($size * 0.5)
    $topY = [single]($size * 0.25)
    $tipY = [single]($size * 0.59)
    $wingX = [single]($size * 0.15)
    $wingY = [single]($tipY - $wingX)
    $barY = [single]($size * 0.72)
    $barHalf = [single]($size * 0.205)

    $g.DrawLine($pen, $cx, $topY, $cx, $tipY)
    $g.DrawLine($pen, [single]($cx - $wingX), $wingY, $cx, $tipY)
    $g.DrawLine($pen, [single]($cx + $wingX), $wingY, $cx, $tipY)
    $g.DrawLine($pen, [single]($cx - $barHalf), $barY, [single]($cx + $barHalf), $barY)

    $pen.Dispose()
    $glossBrush.Dispose()
    $gradBrush.Dispose()
    $path.Dispose()
    $g.Dispose()
    return $bmp
}

$png256 = New-VeloIconBitmap 256
$pngPath = Join-Path $buildDir 'icon.png'
$png256.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
$png256.Dispose()

$sizes = @(16, 24, 32, 48, 64, 128, 256)
$pngBuffers = @()

foreach ($sz in $sizes) {
    $bmp = New-VeloIconBitmap $sz
    $ms = [System.IO.MemoryStream]::new()
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngBuffers += ,@($sz, $ms.ToArray())
    $ms.Dispose()
    $bmp.Dispose()
}

$icoPath = Join-Path $buildDir 'icon.ico'
$fs = [System.IO.File]::Open($icoPath, [System.IO.FileMode]::Create)
$bw = [System.IO.BinaryWriter]::new($fs)

$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]$pngBuffers.Count)

$offset = 6 + (16 * $pngBuffers.Count)
foreach ($entry in $pngBuffers) {
    $sz = [int]$entry[0]
    $bytes = [byte[]]$entry[1]
    $dimByte = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
    $bw.Write($dimByte)
    $bw.Write($dimByte)
    $bw.Write([byte]0)
    $bw.Write([byte]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]32)
    $bw.Write([UInt32]$bytes.Length)
    $bw.Write([UInt32]$offset)
    $offset += $bytes.Length
}

foreach ($entry in $pngBuffers) {
    $bw.Write([byte[]]$entry[1])
}

$bw.Flush()
$bw.Dispose()
$fs.Dispose()

Write-Output "Ícones gerados com sucesso: $pngPath e $icoPath"
