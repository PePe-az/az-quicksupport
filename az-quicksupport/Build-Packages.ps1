param(
    [Parameter(Mandatory)][string]$EngineDirectory,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][string]$Origin,
    [Parameter(Mandatory)][string]$PublicKey,
    [string]$Wix = 'wix.exe'
)

$ErrorActionPreference = 'Stop'
if ($Version -cnotmatch '^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,4})\z') {
    throw 'Use an MSI version in the form major.minor.build.'
}
$versionParts = $Version.Split('.')
if ([int]$versionParts[0] -gt 255 -or [int]$versionParts[1] -gt 255 -or [int]$versionParts[2] -gt 65535) {
    throw 'Version components exceed Windows Installer limits.'
}

$engine = (Resolve-Path -LiteralPath $EngineDirectory).Path
$entries = @(Get-ChildItem -LiteralPath $engine -Force)
foreach ($required in @('rustdesk.exe', 'librustdesk.dll', 'flutter_windows.dll', 'data', 'LICENSE')) {
    if ($entries.Name -cnotcontains $required) { throw "Flutter runtime is missing $required." }
}
$runtimeFiles = @(Get-ChildItem -LiteralPath $engine -Recurse -Force)
foreach ($item in $runtimeFiles) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link in runtime: $($item.Name)" }
    if ($item.Name -match 'sciter') { throw "Sciter cannot be included in the SignPath release: $($item.Name)" }
}

$output = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $output) { throw 'Choose a new output directory for each build.' }
New-Item -ItemType Directory -Path $output | Out-Null
$package = Join-Path $output 'packages'
$engineZip = Join-Path $output 'engine.zip'
$keyFile = Join-Path $output 'server-public-key.txt'
[IO.File]::WriteAllText($keyFile, $PublicKey.Trim())
$previousVersion = $env:AZ_QUICKSUPPORT_VERSION
try {
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    $names = $entries.Name
    & $tar -a -cf $engineZip -C $engine -- @names
    if ($LASTEXITCODE -ne 0) { throw "Runtime archive failed with exit code $LASTEXITCODE." }

    $env:AZ_QUICKSUPPORT_VERSION = $Version
    & node.exe (Join-Path $PSScriptRoot 'app\build-windows.mjs') $engineZip $Origin $keyFile $package
    if ($LASTEXITCODE -ne 0) { throw "Launcher build failed with exit code $LASTEXITCODE." }

    $operator = Join-Path $package 'AZ-QuickSupport-Serwisant.exe'
    $msi = Join-Path $package 'AZ-QuickSupport-Serwisant.msi'
    $wixArgs = @('build', (Join-Path $PSScriptRoot 'Operator.wxs'), '-arch', 'x64',
        '-d', "Version=$Version", '-d', "OperatorExe=$operator", '-o', $msi,
        '-pdb', (Join-Path $output 'Operator.wixpdb'))
    if ([IO.Path]::GetExtension($Wix) -ieq '.dll') { & dotnet.exe $Wix @wixArgs }
    else { & $Wix @wixArgs }
    if ($LASTEXITCODE -ne 0) { throw "Installer build failed with exit code $LASTEXITCODE." }
} finally {
    $env:AZ_QUICKSUPPORT_VERSION = $previousVersion
}
