Add-Type -AssemblyName System.Drawing
$path = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\uploaded_ref_halo_pixel_zoom.png'
$bmp = New-Object System.Drawing.Bitmap($path)
Write-Host "Width: $($bmp.Width) Height: $($bmp.Height)"
$midX = [math]::Floor($bmp.Width / 2)
for ($y = 0; $y -lt $bmp.Height; $y += 2) {
    $p = $bmp.GetPixel($midX, $y)
    if ($p.R -lt 250 -or $p.G -lt 250 -or $p.B -lt 250) {
        $r = $p.R
        $g = $p.G
        $b = $p.B
        Write-Host "y=${y} R=${r} G=${g} B=${b}"
    }
}
$bmp.Dispose()
