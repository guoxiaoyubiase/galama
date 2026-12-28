# Optional layout checks for developers on modern Windows. Uses no live profile.
$ErrorActionPreference = 'Stop'
$plugin = (Resolve-Path (Join-Path $PSScriptRoot '../plugins/galama')).Path
$outDir = Join-Path $PSScriptRoot ('../dist/monitor-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($outDir)
$outDir = (Resolve-Path -LiteralPath $outDir).Path
$sample = Join-Path $outDir 'status.txt'
$resources = foreach ($name in 'glm','study','focus','success') {
    '/resource:' + (Join-Path $plugin "art\$name.png") + ",$name.png"
}
$count = 0
foreach ($framework in 'v2.0.50727','v3.5','v4.0.30319') {
    $csc = Join-Path $env:SystemRoot "Microsoft.NET\Framework\$framework\csc.exe"
    if (-not (Test-Path -LiteralPath $csc)) { continue }
    $output = Join-Path $outDir "monitor-$framework.exe"
    & $csc /nologo /codepage:65001 /target:winexe /platform:anycpu /optimize+ "/out:$output" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll @resources (Join-Path $plugin 'monitor\Monitor.cs')
    if ($LASTEXITCODE -ne 0) { throw "Failed to build $framework" }
    $hashes = @()
    foreach ($pose in '0','1','2','3','old','stale','invalid','active','due','computer','badReason') {
        $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        if ($pose -eq 'stale') { $stamp -= 90000 }
        $row = "GALAMA1|$stamp|2|4|1|3|6|0|0"
        if ($pose -ne 'old') {
            if ($pose -eq 'invalid') { $row += '|9' }
            elseif ($pose -eq 'stale') { $row += '|1' }
            else { $row += "|$pose" }
        }
        if ($pose -eq 'active') { $row = "GALAMA2|$stamp|2|4|1|3|6|0|0|1|4|1|1111111111" }
        if ($pose -eq 'due') { $row = "GALAMA2|$stamp|0|0|0|0|2|0|0|0|1|5|1111111111" }
        if ($pose -eq 'computer') { $row = "GALAMA2|$stamp|0|0|0|0|2|0|0|1|1|11|1111111111" }
        if ($pose -eq 'badReason') { $row = "GALAMA2|$stamp|0|0|0|0|2|0|0|0|1|100|1111111111" }
        Set-Content -LiteralPath $sample -Value $row -Encoding Ascii
        $image = Join-Path $outDir "monitor-$framework-$pose.png"
        $p = Start-Process -WindowStyle Hidden -FilePath $output -Wait -PassThru -ArgumentList @('--render', ('"' + $sample + '"'), ('"' + $image + '"'))
        $expected = if ($pose -in 'stale','invalid','badReason') { 3 } else { 0 }
        if ($p.ExitCode -ne $expected -or -not (Test-Path -LiteralPath $image)) {
            throw "Bad monitor status ($framework, $pose), exit $($p.ExitCode)"
        }
        if ($pose -in '0','1','2','3') { $hashes += (Get-FileHash -LiteralPath $image).Hash }
    }
    if (($hashes | Sort-Object -Unique).Count -ne 4) { throw 'One or more portraits are identical.' }
    $count++
    Write-Output "$framework passed all poses, legacy status, expiry and invalid selection"
}
if (-not $count) { throw 'No .NET Framework C# compiler found.' }
Write-Output $outDir
