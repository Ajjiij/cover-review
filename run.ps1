param([int]$Port = 8771)
$ErrorActionPreference = 'Stop'
$env:COVER_PORT = $Port
& node (Join-Path $PSScriptRoot 'server.mjs')
