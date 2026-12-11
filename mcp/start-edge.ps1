# Start Edge with CDP debugging for wix-studio-mcp (dedicated profile, logged in).
$ErrorActionPreference = "Stop"

$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if (-not (Test-Path $edge)) { throw "Edge not found: $edge" }

$profileDir = Join-Path $env:USERPROFILE ".wix-studio-mcp\edge-profile\User Data"
$editor = "https://shenzuyan9-my-site-129.editor.wix.com/studio/dbc2f0cb-e202-483a-8f62-ebb6c0770eac?metaSiteId=a54fa542-47fa-4519-8bb0-a31d01b1c0cd"

$running = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
  Where-Object { $_.CommandLine -like "*remote-debugging-port=9222*" }

if (-not $running) {
  Start-Process $edge -ArgumentList @(
    "--user-data-dir=`"$profileDir`"",
    "--remote-debugging-port=9222",
    "--remote-allow-origins=*",
    "--no-first-run",
    "--no-default-browser-check",
    $editor
  )
}

for ($i = 0; $i -lt 40; $i++) {
  try {
    $v = Invoke-RestMethod "http://127.0.0.1:9222/json/version" -TimeoutSec 2
    Write-Output ("CDP OK: " + $v.Browser)
    exit 0
  } catch {
    Start-Sleep -Milliseconds 500
  }
}
throw "CDP not ready on 9222. Check whether another Edge instance owns the profile."
