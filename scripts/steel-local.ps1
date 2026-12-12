<#
  Self-hosted Steel browser on this computer, reachable from the staging backend through ngrok (temporary, until the
  container moves to Railway). One command starts all three pieces and prints what to paste in staging:

    Settings > Browser, hosting, speed > Steel Browser:  URL = the https ngrok address,  API key = the gate key

    powershell -ExecutionPolicy Bypass -File scripts\steel-local.ps1          # start (or restart) everything
    powershell -ExecutionPolicy Bypass -File scripts\steel-local.ps1 -Stop    # stop the gate, ngrok and the container

  Pieces (docs/architecture.md section 4.B):
    1. Docker container livecraft-steel (ghcr.io/steel-dev/steel-browser-api), port 3000 on 127.0.0.1 only. Steel itself
       checks no key, so it is never exposed directly.
    2. scripts/steel-gate.mjs on 127.0.0.1:3100: checks the key (Steel-Api-Key header or apiKey query) and rewrites
       Steel's 127.0.0.1 addresses to the public one. Key: ~/.config/livecrafts/steel-gate.key (made on first run).
    3. ngrok http 3100: the public https address. The free address changes on every restart: paste the new one.
  The laptop must stay on and awake while staging uses it.
#>
param([switch]$Stop, [string]$Image = "ghcr.io/steel-dev/steel-browser-api:latest")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$state = Join-Path $root "data\steel-local"
New-Item -ItemType Directory -Force $state | Out-Null
$pidFile = Join-Path $state "pids.json"

function Stop-Ours {
  if (Test-Path $pidFile) {
    $p = Get-Content $pidFile -Raw | ConvertFrom-Json
    foreach ($id in @($p.gate, $p.ngrok)) { if ($id) { try { Stop-Process -Id $id -Force -ErrorAction Stop } catch {} } }
    Remove-Item $pidFile -Force
  }
}

if ($Stop) {
  Stop-Ours
  docker stop livecraft-steel 2>$null | Out-Null
  Write-Host "Stopped the gate, ngrok and the Steel container."
  exit 0
}

foreach ($cmd in "docker", "node", "ngrok") {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "$cmd is not installed or not on PATH." }
}
docker info --format "{{.ServerVersion}}" 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Docker is not running. Start Docker Desktop and run this again." }

# ---- 1. the key the gate checks (made once, kept)
$keyDir = Join-Path $HOME ".config\livecrafts"
$keyFile = Join-Path $keyDir "steel-gate.key"
if (-not (Test-Path $keyFile)) {
  New-Item -ItemType Directory -Force $keyDir | Out-Null
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $key = [Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
  [IO.File]::WriteAllText($keyFile, $key)
  Write-Host "Made a new gate key in $keyFile"
}
$key = (Get-Content $keyFile -Raw).Trim()

# ---- 2. the Steel container
$exists = docker ps -a --filter "name=^livecraft-steel$" --format "{{.Names}}"
if (-not $exists) {
  Write-Host "Starting a new Steel container (the first image download is about 1.5 GB)..."
  # Our own start command, not the image's entrypoint.sh: the image published on 2026-12-11 shipped that script
  # EMPTY, so the container started, did nothing and exited (restarting forever, no logs). This does what it should:
  # a virtual display for Chromium, then the API on 0.0.0.0:3000 inside the container.
  $start = 'rm -f /tmp/.X10-lock; Xvfb :10 -screen 0 1920x1080x24 -nolisten tcp >/dev/null 2>&1 & cd /app/api && exec node ./build/index.js'
  docker run -d --name livecraft-steel --restart unless-stopped -p 127.0.0.1:3000:3000 --shm-size=1g `
    -e HOST=0.0.0.0 -e PORT=3000 --entrypoint /usr/bin/tini $Image -- sh -c $start | Out-Null
} else {
  docker start livecraft-steel | Out-Null
}
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 http://127.0.0.1:3000/v1/health | Out-Null; $ready = $true; break } catch { Start-Sleep -Seconds 2 }
}
if (-not $ready) { throw "Steel did not answer on http://127.0.0.1:3000/v1/health. See: docker logs livecraft-steel" }
Write-Host "Steel is up on http://127.0.0.1:3000"

# ---- 3. the gate and the tunnel (restarted, so a stale ngrok address never lingers)
Stop-Ours
# Port 3110, and ngrok pointed at 127.0.0.1 by number: "localhost" resolves to IPv6 [::1] first, and on this
# machine another dev server (Next.js) answers [::]:3100, so the tunnel reached that app instead of the gate.
$gatePort = 3110
$env:STEEL_GATE_PORT = "$gatePort"
$gate = Start-Process node -ArgumentList "`"$root\scripts\steel-gate.mjs`"" -WorkingDirectory $root -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput (Join-Path $state "gate.log") -RedirectStandardError (Join-Path $state "gate.err.log")
$ngrok = Start-Process ngrok -ArgumentList "http", "http://127.0.0.1:$gatePort", "--log", "stdout" -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput (Join-Path $state "ngrok.log") -RedirectStandardError (Join-Path $state "ngrok.err.log")
@{ gate = $gate.Id; ngrok = $ngrok.Id } | ConvertTo-Json | Set-Content $pidFile -Encoding UTF8

$public = $null
for ($i = 0; $i -lt 30 -and -not $public; $i++) {
  Start-Sleep -Seconds 1
  try { $public = ((Invoke-RestMethod -TimeoutSec 3 http://127.0.0.1:4040/api/tunnels).tunnels | Where-Object { $_.public_url -like "https://*" } | Select-Object -First 1).public_url } catch {}
}
if (-not $public) { throw "ngrok did not report a public address. See $state\ngrok.log (is your ngrok authtoken set? ngrok config add-authtoken ...)" }

# ---- check the whole path from outside, with the key (and without it: must be refused)
# A non-browser User-Agent and ngrok-skip-browser-warning: otherwise ngrok's free plan answers with its own warning
# page (status 200), which made the "without the key" check look like the gate had let it through.
$plain = @{ "ngrok-skip-browser-warning" = "1" }
$h = @{ "ngrok-skip-browser-warning" = "1"; "Steel-Api-Key" = $key }
try { Invoke-RestMethod -TimeoutSec 15 -UserAgent "livecrafts-check" -Headers $h "$public/v1/sessions" | Out-Null } catch { throw "Steel is not reachable through $public with the key: $($_.Exception.Message)" }
$refused = $false
try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 -UserAgent "livecrafts-check" -Headers $plain "$public/v1/sessions" | Out-Null } catch { $refused = ($_.Exception.Response.StatusCode.value__ -eq 401) }
if (-not $refused) { throw "The gate let a request without the key through. Stop and check scripts/steel-gate.mjs." }

Write-Host ""
Write-Host "Steel is reachable from outside, and only with the key."
Write-Host "Paste in staging: Settings > Browser, hosting, speed > Steel Browser"
Write-Host "  URL:     $public"
Write-Host "  API key: (the contents of $keyFile)"
Write-Host "The ngrok address changes when ngrok restarts: run this script again and paste the new one."
