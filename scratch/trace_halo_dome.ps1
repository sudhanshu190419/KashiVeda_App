Add-Type -AssemblyName System.Drawing
$path = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\.user_uploaded\media_1794170282111_88ebcfdb.png'
$bmp = New-Object System.Drawing.Bitmap($path)

Write-Host "X, HaloY, DomeY"
for ($x = 180; $x -le 300; $x += 5) {
    # Scan from y=25 down
    $haloY = $null
    $domeY = $null
    for ($y = 25; $y -le 70; $y++) {
        $p = $bmp.GetPixel($x, $y)
        # Golden line pixel check
        if ($p.R -lt 250 -or $p.G -lt 240 -or $p.B -lt 220) {
            if ($null -eq $haloY) {
                $haloY = $y
            } elseif ($null -eq $domeY -and $y -gt ($haloY + 3)) {
                # Ensure there was a gap
                $domeY = $y
            }
        }
    }
    Write-Host "$x, $haloY, $domeY"
}
$bmp.Dispose()

