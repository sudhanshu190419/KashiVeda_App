Add-Type -AssemblyName System.Drawing
$path = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\uploaded_ref_halo_pixel_zoom.png'
$bmp = New-Object System.Drawing.Bitmap($path)

Write-Host "Tracing curves..."
# For X from 120 to 480 (step 10)
for ($x = 120; $x -le 480; $x += 15) {
    # Find outer orange arc (first significant non-white pixel)
    $yHalo = -1
    $yWhiteBorder = -1
    $yButton = -1

    for ($y = 40; $y -lt 220; $y++) {
        $p = $bmp.GetPixel($x, $y)
        # Background is nearly white (> 248)
        $isColored = ($p.R -lt 248 -or $p.G -lt 230 -or $p.B -lt 200)
        
        if ($yHalo -eq -1 -and $isColored) {
            $yHalo = $y
        }
        # Once we pass the halo and find white background again, the next colored is white dome border
        if ($yHalo -ne -1 -and $yWhiteBorder -eq -1 -and $y -gt ($yHalo + 8)) {
            # Check if it was white in between
            $prevP = $bmp.GetPixel($x, $y - 3)
            $prevIsWhite = ($prevP.R -ge 245 -and $prevP.G -ge 235 -and $prevP.B -ge 220)
            if ($prevIsWhite -and $isColored) {
                $yWhiteBorder = $y
            }
        }
    }
    Write-Host "X=$x : HaloY=$yHalo, WhiteBorderY=$yWhiteBorder"
}
$bmp.Dispose()

