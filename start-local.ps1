# Starts DUBI with the settings from the .env file next to this script.
# Run:  powershell -ExecutionPolicy Bypass -File .\start-local.ps1
# .env is git-ignored. Never commit it, and never paste its contents into a chat.
Set-Location $PSScriptRoot
$envFile = Join-Path $PSScriptRoot '.env'
if (-not (Test-Path $envFile)) { Write-Host "No .env file found next to this script. Create one first (see .env.example)." -ForegroundColor Red; exit 1 }
$loaded = @()
Get-Content $envFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -eq '' -or $line.StartsWith('#')) { return }
    $i = $line.IndexOf('=')
    if ($i -lt 1) { return }
    $k = $line.Substring(0, $i).Trim()
    $v = $line.Substring($i + 1).Trim().Trim('"').Trim("'")
    if ($k -notmatch '^[A-Z][A-Z0-9_]*$') { return }      # not a setting name (e.g. text from a comment)
    if ($v -eq '') { return }                              # empty = not set
    [Environment]::SetEnvironmentVariable($k, $v, 'Process')
    $loaded += $k
}
Write-Host ("Loaded settings: " + ($loaded -join ', ')) -ForegroundColor Green
node server.js