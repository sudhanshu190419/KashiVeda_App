Add-Type -AssemblyName System.Drawing
$path = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\.user_uploaded\media_1794170282111_88ebcfdb.png'
$bmp = New-Object System.Drawing.Bitmap($path)
Write-Host "Ref width: $($bmp.Width), height: $($bmp.Height)"

# Let's find:
# 1. Total height of navbar in ref
# 2. Position of flat top edge of navbar on left side (e.g. X = 100)
# 3. Position of bottom edge or baseline
# 4. Position of Home icon, label
# 5. Position of Kundli button top, center, bottom, label

$midX = [math]::Floor($bmp.Width / 2)
Write-Host "MidX = $midX"

# Left side at X = 120 (Home tab area):
for ($y = 0; $y -lt $bmp.Height; $y += 2) {
    $p = $bmp.GetPixel(120, $y)
    # Background outside navbar is pure white: R>250, G>250, B>250
    if ($p.R -lt 250 -or $p.G -lt 248 -or $p.B -lt 245) {
        Write-Host "Left X=120: first non-white at y=$y (R=$($p.R) G=$($p.G) B=$($p.B))"
        break
    }
}

# Center at MidX:
# Find halo top, halo dot, gap, dome top, button top, button bottom, label
for ($y = 0; $y -lt $bmp.Height; $y += 1) {
    $p = $bmp.GetPixel($midX, $y)
    if ($p.R -lt 250 -or $p.G -lt 248 -or $p.B -lt 245) {
        Write-Host "Center MidX: first non-white at y=$y (R=$($p.R) G=$($p.G) B=$($p.B))"
        break
    }
}

$bmp.Dispose()

