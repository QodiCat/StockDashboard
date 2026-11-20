$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath (Join-Path $root 'frontend')
npm.cmd run dev
exit $LASTEXITCODE
