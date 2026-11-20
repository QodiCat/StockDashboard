$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath (Join-Path $root 'backend')
& (Join-Path $root '.venv/Scripts/python.exe') -m app.cli serve
exit $LASTEXITCODE
