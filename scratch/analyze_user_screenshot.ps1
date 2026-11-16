Add-Type -AssemblyName System.Drawing
$path = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\.user_uploaded\media_1794169783246_1634bf52.jpg'
$bmp = New-Object System.Drawing.Bitmap($path)
Write-Host "Width: $($bmp.Width) Height: $($bmp.Height)"

# In this screenshot, the navbar is at the bottom.
# Let's search for the orange button near the bottom center.
$midX = [math]::Floor($bmp.Width / 2)
# Scan vertically from bottom - 300 to bottom
for ($y = $bmp.Height - 350; $y -lt $bmp.Height - 50; $y += 4) {
    $p = $bmp.GetPixel($midX, $y)
    Write-Host "y=${y} R=$($p.R) G=$($p.G) B=$($p.B)"
}
$bmp.Dispose()

