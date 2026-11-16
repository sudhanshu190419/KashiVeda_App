Add-Type -AssemblyName System.Drawing
$path = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\uploaded_ref_halo_pixel_zoom.png'
$bmp = New-Object System.Drawing.Bitmap($path)

# Let's inspect along different X coordinates
for ($x = 100; $x -le 500; $x += 50) {
    Write-Host "--- X = $x ---"
    for ($y = 40; $y -le 160; $y += 2) {
        $p = $bmp.GetPixel($x, $y)
        # Check if it is a colored line (not white/cream background)
        # Background is R>250, G>240, B>230
        if ($p.R -lt 248 -or $p.G -lt 230 -or $p.B -lt 200) {
            $r = $p.R; $g = $p.G; $b = $p.B
            Write-Host "  y=${y} R=${r} G=${g} B=${b}"
        }
    }
}
$bmp.Dispose()

