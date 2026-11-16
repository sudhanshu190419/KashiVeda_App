Add-Type -AssemblyName System.Drawing
$path = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\.user_uploaded\media_1794169783246_1634bf52.jpg'
$bmp = New-Object System.Drawing.Bitmap($path)

$cropRect = New-Object System.Drawing.Rectangle(0, ($bmp.Height - 160), $bmp.Width, 160)
$cropped = $bmp.Clone($cropRect, $bmp.PixelFormat)
$outPath = 'C:\Users\Sudhanshu\.gemini\antigravity\brain\5fc07fac-f046-40c1-b98b-b48d6d3f0f07\user_navbar_crop.png'
$cropped.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
$cropped.Dispose()
$bmp.Dispose()
Write-Host "Saved user navbar crop to $outPath"

