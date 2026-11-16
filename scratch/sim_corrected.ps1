Add-Type -AssemblyName System.Drawing

$W = 390
$cx = 195
$crestH = 26
$flatBarH = 64
$bottomInset = 16
$totalH = $crestH + $flatBarH + $bottomInset

$cy_btn = 37
$r_btn = 23 # diameter = 46
$domeRadius = 40
$domeApexY = 9.5
$haloApexY = 4.5

$bmp = New-Object System.Drawing.Bitmap $W, $totalH
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::FromArgb(250, 246, 240))

# 1. White / Cream shell path with dome
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$cornerRadius = 24
$path.AddLine(0, $crestH + $cornerRadius, 0, $totalH)
$path.AddLine(0, $totalH, $W, $totalH)
$path.AddLine($W, $totalH, $W, $crestH + $cornerRadius)
$path.AddArc($W - $cornerRadius * 2, $crestH, $cornerRadius * 2, $cornerRadius * 2, 0, -90)
$path.AddLine($W - $cornerRadius, $crestH, $cx + $domeRadius, $crestH)

# Smooth cubic bezier for the white dome
# From cx + domeRadius, crestH to cx, domeApexY
$path.AddBezier([float]($cx + $domeRadius), [float]$crestH, [float]($cx + 25), [float]$crestH, [float]($cx + 17), [float]$domeApexY, [float]$cx, [float]$domeApexY)
# From cx, domeApexY to cx - domeRadius, crestH
$path.AddBezier([float]$cx, [float]$domeApexY, [float]($cx - 17), [float]$domeApexY, [float]($cx - 25), [float]$crestH, [float]($cx - $domeRadius), [float]$crestH)

$path.AddLine($cx - $domeRadius, $crestH, $cornerRadius, $crestH)
$path.AddArc(0, $crestH, $cornerRadius * 2, $cornerRadius * 2, -90, -90)
$path.CloseFigure()

# Fill white/cream shell
$whiteBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 253, 248))
$g.FillPath($whiteBrush, $path)

# Border of shell (subtle warm golden-cream)
$borderPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(239, 227, 213), 1.0)
$g.DrawPath($borderPen, $path)

# 2. Sacred Golden / Orange Halo Arc directly UPON (ABOVE) the white dome
$haloGold = [System.Drawing.Color]::FromArgb(224, 146, 52)
$haloJewel = [System.Drawing.Color]::FromArgb(204, 115, 24)

# Floating halo arc: starts at cx - 44, crestH - 4 (22), rises to haloApexY (4.5), ends at cx + 44, 22
$outerArcPen = New-Object System.Drawing.Pen ($haloGold, 1.6)
$outerArcPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$outerArcPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawBezier($outerArcPen, [float]($cx - 44), [float]($crestH - 4), [float]($cx - 24), [float]$haloApexY, [float]($cx + 24), [float]$haloApexY, [float]($cx + 44), [float]($crestH - 4))

# Jewel Dot at the halo apex (sitting right on the arc crest)
$jewelBrush = New-Object System.Drawing.SolidBrush ($haloJewel)
$g.FillEllipse($jewelBrush, [float]($cx - 1.3), [float]($haloApexY - 1.3), 2.6, 2.6)

# 3. Kundli Button
$btnX = $cx - $r_btn
$btnY = $cy_btn - $r_btn
$btnD = $r_btn * 2
# Outer golden ring (with 1.5px border)
$btnRingPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(222, 138, 58), 1.5)
$btnRingBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 253, 248))
$g.FillEllipse($btnRingBrush, [float]$btnX, [float]$btnY, [float]$btnD, [float]$btnD)
$g.DrawEllipse($btnRingPen, [float]$btnX, [float]$btnY, [float]$btnD, [float]$btnD)

# Inner saffron disc
$r_disc = 20
$discX = $cx - $r_disc
$discY = $cy_btn - $r_disc
$discD = $r_disc * 2
$saffronBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (
    (New-Object System.Drawing.PointF ($cx, $discY)),
    (New-Object System.Drawing.PointF ($cx, ($discY + $discD))),
    [System.Drawing.Color]::FromArgb(217, 107, 28),
    [System.Drawing.Color]::FromArgb(184, 75, 8)
)
$g.FillEllipse($saffronBrush, [float]$discX, [float]$discY, [float]$discD, [float]$discD)

# Inner Vedic chart grid
$gridPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 247, 238), 1.6)
$gridW = 22
$gridH = 22
$g.DrawRectangle($gridPen, [float]($cx - $gridW/2), [float]($cy_btn - $gridH/2), [float]$gridW, [float]$gridH)
$g.DrawLine($gridPen, [float]($cx - $gridW/2), [float]($cy_btn - $gridH/2), [float]($cx + $gridW/2), [float]($cy_btn + $gridH/2))
$g.DrawLine($gridPen, [float]($cx + $gridW/2), [float]($cy_btn - $gridH/2), [float]($cx - $gridW/2), [float]($cy_btn + $gridH/2))
$p1 = New-Object System.Drawing.PointF ($cx), ($cy_btn - $gridH/2)
$p2 = New-Object System.Drawing.PointF ($cx + $gridW/2), ($cy_btn)
$p3 = New-Object System.Drawing.PointF ($cx), ($cy_btn + $gridH/2)
$p4 = New-Object System.Drawing.PointF ($cx - $gridW/2), ($cy_btn)
$g.DrawPolygon($gridPen, ($p1, $p2, $p3, $p4))

# Label "Kundli"
$font = New-Object System.Drawing.Font ("Segoe UI", 8.5, [System.Drawing.FontStyle]::Bold)
$labelBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(196, 90, 4))
$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = [System.Drawing.StringAlignment]::Center
$g.DrawString("Kundli", $font, $labelBrush, [float]$cx, [float]($cy_btn + $r_btn + 3), $sf)

# Add other tabs for complete comparison
$fontNormal = New-Object System.Drawing.Font ("Segoe UI", 8.5, [System.Drawing.FontStyle]::Regular)
$inactiveBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(58, 46, 38))
$tabW = $W / 5
$g.DrawString("Home", $fontNormal, $inactiveBrush, [float]($tabW * 0.5), [float]($crestH + 42), $sf)
$g.DrawString("Pujas", $fontNormal, $inactiveBrush, [float]($tabW * 1.5), [float]($crestH + 42), $sf)
$g.DrawString("My Pujas", $fontNormal, $inactiveBrush, [float]($tabW * 3.5), [float]($crestH + 42), $sf)
$g.DrawString("Account", $fontNormal, $inactiveBrush, [float]($tabW * 4.5), [float]($crestH + 42), $sf)

$outPath = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\sim_corrected2.png'
$bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Host "Saved corrected simulation to $outPath"
