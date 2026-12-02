# A dedicated GunGame server on Windows: puts the server's files into %USERPROFILE%\gg-server and starts it.
#   irm https://raw.githubusercontent.com/pavellegen/gungame-ds/main/install.ps1 | iex
# Again later: %USERPROFILE%\gg-server\gg-server.cmd   (the same line also updates the server's files, the settings stay)
# Needs Node.js 22 or newer (npm comes with it); no browser. This file is plain ASCII: PowerShell may read a download as another code page.
$ErrorActionPreference = 'Stop'
$kit = 'https://raw.githubusercontent.com/pavellegen/gungame-ds/main'
$dir = Join-Path $HOME 'gg-server'

$v = 0
try { $v = [int]((& node -v) -replace '^v(\d+).*', '$1') } catch {}
if ($v -lt 22) {
  Write-Host 'Node.js 22 or newer is needed. Install it with:  winget install OpenJS.NodeJS.LTS   (or from https://nodejs.org),'
  Write-Host 'then open a new PowerShell window and run the same line again.'
  return
}

New-Item -ItemType Directory -Force $dir | Out-Null
Set-Location $dir
Write-Host "Downloading the server into $dir ..."
foreach ($f in 'gg-server.mjs', 'gg-game.mjs', 'package.json', 'package-lock.json', 'README.md') {
  Invoke-WebRequest "$kit/$f" -OutFile "$f.part" -UseBasicParsing
  Move-Item -Force "$f.part" $f
}
& npm.cmd ci --omit=dev --no-audit --no-fund --loglevel=error
if ($LASTEXITCODE -ne 0) { Write-Host 'npm could not install the packages.'; return }
Set-Content -Encoding ASCII gg-server.cmd "@echo off`r`ncd /d `"%~dp0`"`r`nnode gg-server.mjs %*"
Write-Host "Done. Next time: $dir\gg-server.cmd"
& node gg-server.mjs
