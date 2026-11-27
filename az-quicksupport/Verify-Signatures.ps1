param(
    [Parameter(Mandatory)][ValidateSet('engine', 'release')][string]$Phase,
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][string]$Version,
    [string]$EngineArchive
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $Directory).Path
$operator = 'AZ-QuickSupport-Serwisant.exe'
$binaries = if ($Phase -eq 'engine') { @('rustdesk.exe', 'librustdesk.dll') } else {
    @('AZ-Serwis-Pomoc-Klient.exe', $operator, 'AZ-QuickSupport-Serwisant.msi')
}

function Assert-FoundationSignature([string]$File) {
    $signature = Get-AuthenticodeSignature -LiteralPath $File
    if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate) {
        throw "Invalid Authenticode signature or missing timestamp for $File ($($signature.Status))."
    }
    $nameType = [Security.Cryptography.X509Certificates.X509NameType]::SimpleName
    if ($signature.SignerCertificate.GetNameInfo($nameType, $false) -ne 'SignPath Foundation') {
        throw "Unexpected Authenticode publisher for $File ($($signature.SignerCertificate.Subject))."
    }
    if ([IO.Path]::GetExtension($File) -ne '.msi') {
        $metadata = [Diagnostics.FileVersionInfo]::GetVersionInfo($File)
        if ($metadata.ProductName -cne 'AZ QuickSupport' -or $metadata.ProductVersion -cne $Version) {
            throw "Unexpected product metadata for $File ($($metadata.ProductName) $($metadata.ProductVersion))."
        }
    }
    Write-Host "Verified $([IO.Path]::GetFileName($File)) ($($signature.SignerCertificate.Subject))"
}

foreach ($file in $binaries) { Assert-FoundationSignature (Join-Path $root $file) }

if ($Phase -eq 'engine') {
    $nameType = [Security.Cryptography.X509Certificates.X509NameType]::SimpleName
    $core = Join-Path $root 'librustdesk.dll'
    $dependencies = Get-ChildItem -LiteralPath $root -Recurse -File -Filter '*.dll' | Where-Object FullName -ne $core
    foreach ($file in $dependencies) {
        $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
        if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate -or
            $signature.SignerCertificate.GetNameInfo($nameType, $false) -cne 'PURSLANE') {
            throw "Invalid upstream Authenticode signature for $($file.Name)."
        }
    }
}

if ($Phase -eq 'release') {
    if (-not $EngineArchive) { throw 'The exact signed engine ZIP is required to verify the launchers.' }
    $archive = (Resolve-Path -LiteralPath $EngineArchive).Path
    $expanded = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('az-msi-check-' + [guid]::NewGuid()))).FullName
    $msi = Join-Path $root 'AZ-QuickSupport-Serwisant.msi'
    $arguments = @('/a', ('"' + $msi + '"'), '/qn', ('TARGETDIR="' + $expanded + '"'))
    $installer = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    if ($installer.ExitCode -ne 0) { throw "MSI administrative extraction failed with exit code $($installer.ExitCode)." }
    $installed = @(Get-ChildItem -LiteralPath $expanded -Recurse -File -Filter $operator)
    if ($installed.Count -ne 1) { throw 'Expected exactly one operator executable in the MSI.' }
    Assert-FoundationSignature $installed[0].FullName

    & node.exe (Join-Path $PSScriptRoot 'verify-engine-payload.mjs') $archive `
        (Join-Path $root $binaries[0]) (Join-Path $root $operator) $installed[0].FullName
    if ($LASTEXITCODE -ne 0) { throw 'Release does not contain the verified engine archive.' }
}
