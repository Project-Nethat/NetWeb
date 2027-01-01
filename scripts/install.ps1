#!/usr/bin/env pwsh
$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Py = Get-Command python -ErrorAction SilentlyContinue
if (-not $Py) { $Py = Get-Command py -ErrorAction SilentlyContinue }
if (-not $Py) {
  Write-Error "Python 3 is required to run the NetHat installer."
  exit 1
}
& $Py.Source (Join-Path $ScriptDir "nethat_cli.py") @args
