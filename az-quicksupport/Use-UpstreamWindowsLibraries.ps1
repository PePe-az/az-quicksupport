param([Parameter(Mandatory)][string]$EngineDirectory)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $EngineDirectory).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ('az-upstream-rustdesk-' + [guid]::NewGuid())
$installer = Join-Path $work 'rustdesk-1.5.3-x86_64.msi'
$extracted = Join-Path $work 'extracted'
$download = 'https://github.com/rustdesk/rustdesk/releases/download/1.5.3/rustdesk-1.5.3-x86_64.msi'
$expectedHash = '27F6BFB48A93D524860DD7F4A79E349BE14B6DC71295746CF132A060BA4869C8'
$publisher = 'PURSLANE'
$nameType = [Security.Cryptography.X509Certificates.X509NameType]::SimpleName

# Keep in sync with the pinned Flutter build dependencies. Do not replace the modified RustDesk engine.
$libraries = @(
    'desktop_drop_plugin.dll', 'desktop_multi_window_plugin.dll', 'file_selector_windows_plugin.dll',
    'flutter_custom_cursor_plugin.dll', 'flutter_gpu_texture_renderer_plugin.dll', 'flutter_windows.dll',
    'screen_retriever_plugin.dll', 'texture_rgba_renderer_plugin.dll', 'uni_links_desktop_plugin.dll',
    'url_launcher_windows_plugin.dll', 'window_manager_plugin.dll', 'window_size_plugin.dll'
)
$core = Join-Path $root 'librustdesk.dll'
$dlls = @(Get-ChildItem -LiteralPath $root -Recurse -File -Filter '*.dll' | Where-Object FullName -ne $core)
if ($dlls.Count -ne $libraries.Count -or ($dlls | Where-Object { $_.Name -notin $libraries -or $_.DirectoryName -ne $root })) {
    throw 'The runtime dependencies changed. Review the signed upstream libraries before packaging.'
}

New-Item -ItemType Directory -Path $extracted -Force | Out-Null
try {
    Invoke-WebRequest -Uri $download -OutFile $installer
    if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -cne $expectedHash) {
        throw 'The official RustDesk installer did not match the pinned SHA-256.'
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo($nameType, $false) -cne $publisher) {
        throw 'The official RustDesk installer did not have a valid publisher signature.'
    }
    $arguments = @('/a', ('"' + $installer + '"'), '/qn', ('TARGETDIR="' + $extracted + '"'))
    $process = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Upstream MSI extraction failed with exit code $($process.ExitCode)." }

    $vendorFiles = Get-ChildItem -LiteralPath $extracted -File -Recurse
    $replacements = foreach ($name in $libraries) {
        $matches = @($vendorFiles | Where-Object Name -eq $name)
        if ($matches.Count -ne 1) { throw "Expected one upstream copy of $name." }
        $file = $matches[0]
        $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
        if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate -or
            $signature.SignerCertificate.GetNameInfo($nameType, $false) -cne $publisher) {
            throw "Invalid upstream Authenticode signature for $name."
        }
        $file
    }
    foreach ($file in $replacements) { Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $root $file.Name) -Force }
    Write-Host "Verified and copied $($replacements.Count) signed RustDesk libraries."
} finally {
    $resolved = (Resolve-Path -LiteralPath $work).Path
    if ([IO.Path]::GetDirectoryName($resolved) -eq [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') -and
        [IO.Path]::GetFileName($resolved) -match '^az-upstream-rustdesk-[0-9a-f-]{36}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
