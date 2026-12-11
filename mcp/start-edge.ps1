# Start Edge with CDP debugging for wix-studio-mcp (dedicated profile, logged in).
$ErrorActionPreference = "Stop"

$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if (-not (Test-Path $edge)) { throw "Edge not found: $edge" }

$profileDir = Join-Path $env:USERPROFILE ".wix-studio-mcp\edge-profile\User Data"

# 编辑器地址不写死：优先环境变量 WIX_EDITOR_URL。
# 也可以只启动浏览器、不自动开标签页——之后手动登录并打开 Studio 编辑器，
# MCP 端用 wix_sites 自动发现已打开的标签。
$editor = $env:WIX_EDITOR_URL

$running = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
  Where-Object { $_.CommandLine -like "*remote-debugging-port=9222*" }

if (-not $running) {
  $launchArgs = @(
    "--user-data-dir=`"$profileDir`"",
    "--remote-debugging-port=9222",
    "--remote-allow-origins=*",
    "--no-first-run",
    "--no-default-browser-check"
  )
  if ($editor) {
    $launchArgs += $editor
  } else {
    Write-Output "WIX_EDITOR_URL 未设置：只启动浏览器。请手动登录并打开 Studio 编辑器，再用 wix_sites 发现。"
  }
  Start-Process $edge -ArgumentList $launchArgs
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
