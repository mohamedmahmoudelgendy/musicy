[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[a-zA-Z0-9_.:-]+$')]
    [string] $Serial,

    [Parameter(Mandatory)]
    [ValidatePattern('^[a-zA-Z0-9_.-]+$')]
    [string] $CaseId,

    [string] $AdbPath = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe",

    [string] $ApkPath,

    [string] $OutputDirectory = (Join-Path ([System.IO.Path]::GetTempPath()) 'musicy-qa'),

    [switch] $CaptureScreen
)

$ErrorActionPreference = 'Stop'
$repoDirectory = Split-Path -Parent $PSScriptRoot
$adbExecutable = (Get-Item -LiteralPath $AdbPath).FullName
$appId = 'app.musicy.player'

function Read-MusicyDevice {
    param([Parameter(Mandatory)][string[]] $DeviceArguments)
    $result = & $adbExecutable -s $Serial @DeviceArguments
    if ($LASTEXITCODE -ne 0) {
        throw "Selected Android device did not answer the requested QA inventory command."
    }
    return ($result -join [Environment]::NewLine).Trim()
}

function Read-MusicyField {
    param([string] $Text, [string] $Pattern)
    $match = [regex]::Match($Text, $Pattern, [System.Text.RegularExpressions.RegexOptions]::Multiline)
    if ($match.Success) {
        return $match.Groups[1].Value.Trim()
    }
    return $null
}

if ((Read-MusicyDevice -DeviceArguments @('get-state')) -ne 'device') {
    throw 'The selected Android device is not ready.'
}

$package = Read-MusicyDevice -DeviceArguments @('shell', 'dumpsys', 'package', $appId)
$installedVersionCode = Read-MusicyField $package '^\s*versionCode=(\d+)'
$installedVersionName = Read-MusicyField $package '^\s*versionName=([^\r\n]+)'
$installTime = Read-MusicyField $package '^\s*firstInstallTime=([^\r\n]+)'
$updateTime = Read-MusicyField $package '^\s*lastUpdateTime=([^\r\n]+)'
if (!$installedVersionCode -or !$installedVersionName) {
    throw "Musicy is not installed on the selected device."
}

$api = Read-MusicyDevice -DeviceArguments @('shell', 'getprop', 'ro.build.version.sdk')
$abi = Read-MusicyDevice -DeviceArguments @('shell', 'getprop', 'ro.product.cpu.abi')
$webViewInfo = Read-MusicyDevice -DeviceArguments @('shell', 'dumpsys', 'webviewupdate')
$webView = Read-MusicyField $webViewInfo '^\s*Current WebView package \(name, version\):\s*([^\r\n]+)'
$display = Read-MusicyDevice -DeviceArguments @('shell', 'wm', 'size')
$hash = if ($ApkPath) { (Get-FileHash -LiteralPath $ApkPath -Algorithm SHA256).Hash } else { $null }
$commit = (& git -C $repoDirectory rev-parse --short HEAD).Trim()

$runStamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
$output = Join-Path $OutputDirectory "$runStamp-$CaseId"
$null = New-Item -ItemType Directory -Path $output

$evidence = [System.Collections.Generic.List[string]]::new()
if ($CaptureScreen) {
    $png = Join-Path $output 'screen.png'
    $info = [System.Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $adbExecutable
    $info.Arguments = "-s $Serial exec-out screencap -p"
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $capture = [System.Diagnostics.Process]::Start($info)
    try {
        $destination = [System.IO.File]::Open($png, [System.IO.FileMode]::CreateNew)
        try {
            $capture.StandardOutput.BaseStream.CopyTo($destination)
        } finally {
            $destination.Dispose()
        }
        $capture.WaitForExit()
        if ($capture.ExitCode -ne 0 -or (Get-Item -LiteralPath $png).Length -lt 8) {
            throw 'Android did not return a screenshot.'
        }
        $evidence.Add('screen.png')
    } finally {
        $capture.Dispose()
    }
}

$inventory = [ordered]@{
    caseId = $CaseId
    timestampUtc = [DateTime]::UtcNow.ToString('o')
    gitHead = $commit
    candidateApkSha256 = $hash
    appId = $appId
    versionCode = [int]$installedVersionCode
    versionName = $installedVersionName
    firstInstallTime = $installTime
    lastUpdateTime = $updateTime
    androidApi = $api
    abi = $abi
    webView = $webView
    display = $display
    evidence = $evidence.ToArray()
    acceptanceStatus = 'NOT_RUN'
}
$report = Join-Path $output 'inventory.json'
$inventory | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $report -Encoding UTF8
Get-Item -LiteralPath $report
