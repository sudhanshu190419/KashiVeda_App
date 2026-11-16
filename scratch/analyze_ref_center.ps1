Add-Type -AssemblyName System.Drawing
$path = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\.user_uploaded\media_1794170282111_88ebcfdb.png'
$bmp = New-Object System.Drawing.Bitmap($path)

$midX = 240
for ($y = 30; $y -lt 140; $y++) {
    $p = $bmp.GetPixel($midX, $y)
    Write-Host "y=$y R=$($p.R) G=$($p.G) B=$($p.B)"
}
$bmp.Dispose()

