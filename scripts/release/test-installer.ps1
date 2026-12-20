# Exercise the packaged app on a fresh Windows runner (ADR-0082).
$ErrorActionPreference = 'Stop'
$packages = @(Get-ChildItem target/release/bundle/nsis/*-setup.exe)
if ($packages.Count -ne 1) { throw 'Expected one NSIS installer' }
$dir = Join-Path $env:RUNNER_TEMP 'factorai-test'
$install = Start-Process $packages[0].FullName -ArgumentList '/S', "/D=$dir" -PassThru -Wait
if ($install.ExitCode -ne 0) { throw "Installer failed with exit code $($install.ExitCode)" }

$server = Get-FileHash (Join-Path $dir 'factorai-server')
$expected = Get-FileHash apps/desktop/src-tauri/factorai-server
if ($server.Hash -ne $expected.Hash) { throw 'WSL server differs from the Linux build' }

$app = Start-Process (Join-Path $dir 'factorai.exe') -PassThru
try {
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 1
        $app.Refresh()
        if ($app.HasExited) { throw "App exited with code $($app.ExitCode)" }
        if ($app.MainWindowHandle -ne 0 -and $app.Responding) {
            Write-Host "Opened Windows window '$($app.MainWindowTitle)'"
            return
        }
    }
    throw 'No responsive native window after 60 seconds'
} finally {
    if (-not $app.HasExited) {
        $null = $app.CloseMainWindow()
        if (-not $app.WaitForExit(10000)) { $app.Kill($true) }
    }
}
