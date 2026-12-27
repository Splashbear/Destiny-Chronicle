$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$scriptPath = Join-Path $here 'watchdog-api.ps1'
$env:PGCR_WATCH_DOTSOURCE = '1'
. $scriptPath
Remove-Item Env:PGCR_WATCH_DOTSOURCE

function Get-FreePort {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = $listener.LocalEndpoint.Port
  $listener.Stop()
  return $port
}

function Start-HealthServer([int]$Port, [string]$Body, [int]$StatusCode) {
  $dir = Join-Path $env:TEMP ('dc-health-' + [guid]::NewGuid().ToString())
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $js = Join-Path $dir 'server.js'
  @"
const http = require('http');
const body = $($Body | ConvertTo-Json);
http.createServer((req, res) => {
  res.writeHead($StatusCode, { 'Content-Type': 'application/json' });
  res.end(body);
}).listen($Port, '127.0.0.1');
"@ | Set-Content -Path $js -Encoding ASCII
  $proc = Start-Process -FilePath 'node' -ArgumentList $js -PassThru -WindowStyle Hidden
  $deadline = (Get-Date).AddSeconds(8)
  while ((Get-Date) -lt $deadline) {
    try {
      $client = New-Object System.Net.Sockets.TcpClient
      $client.Connect('127.0.0.1', $Port)
      $client.Close()
      break
    } catch {
      Start-Sleep -Milliseconds 100
    }
  }
  return @{ proc = $proc; dir = $dir }
}

function Stop-HealthServer($server) {
  if ($server -and $server.proc -and -not $server.proc.HasExited) {
    Stop-Process -Id $server.proc.Id -Force -ErrorAction SilentlyContinue
  }
  if ($server -and $server.dir) {
    Remove-Item -Recurse -Force -Path $server.dir -ErrorAction SilentlyContinue
  }
}

function Invoke-Watchdog([hashtable]$EnvVars) {
  $saved = @{}
  foreach ($key in $EnvVars.Keys) {
    $saved[$key] = [Environment]::GetEnvironmentVariable($key)
    [Environment]::SetEnvironmentVariable($key, [string]$EnvVars[$key])
  }
  try {
    $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath) -PassThru -WindowStyle Hidden
    $p.WaitForExit()
    return $p.ExitCode
  } finally {
    foreach ($key in $saved.Keys) {
      [Environment]::SetEnvironmentVariable($key, $saved[$key])
    }
  }
}

Describe 'watchdog decisions' {
  It 'starts when nothing is listening' {
    Get-WatchDecision -HealthOk:$false -Listening:$false -Alive:$false -IsApi:$false -Fails 1 -Threshold 3 -InGrace:$false | Should Be 'start'
  }

  It 'does not kill a live API below the consecutive threshold' {
    Get-WatchDecision -HealthOk:$false -Listening:$true -Alive:$true -IsApi:$true -Fails 2 -Threshold 3 -InGrace:$false | Should Be 'wait'
  }

  It 'restarts a live API only after the threshold' {
    Get-WatchDecision -HealthOk:$false -Listening:$true -Alive:$true -IsApi:$true -Fails 3 -Threshold 3 -InGrace:$false | Should Be 'restart'
  }

  It 'does not kill a listener that is not the API' {
    Get-WatchDecision -HealthOk:$false -Listening:$true -Alive:$true -IsApi:$false -Fails 3 -Threshold 3 -InGrace:$false | Should Be 'foreign'
  }

  It 'does not restart during the startup grace period' {
    Get-WatchDecision -HealthOk:$false -Listening:$true -Alive:$true -IsApi:$true -Fails 3 -Threshold 3 -InGrace:$true | Should Be 'grace'
    Get-WatchDecision -HealthOk:$false -Listening:$false -Alive:$false -IsApi:$false -Fails 1 -Threshold 3 -InGrace:$true | Should Be 'grace'
  }

  It 'resets the failure count on success' {
    Get-WatchDecision -HealthOk:$true -Listening:$true -Alive:$true -IsApi:$true -Fails 3 -Threshold 3 -InGrace:$false | Should Be 'ok'
  }
}

Describe 'watchdog state, lock, and health kinds' {
  $dir = Join-Path $env:TEMP ('dc-watch-' + [guid]::NewGuid().ToString())
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $state = Join-Path $dir 'HEALTH_WATCH_STATE.json'
  $lock = Join-Path $dir 'HEALTH_WATCH.lock'

  It 'counts consecutive failures and resets after a success write' {
    Write-WatchState $state 0 0
    (Read-WatchState $state).fails | Should Be 0
    Write-WatchState $state 1 0
    Write-WatchState $state 2 0
    (Read-WatchState $state).fails | Should Be 2
    Write-WatchState $state 0 0
    (Read-WatchState $state).fails | Should Be 0
  }

  It 'lets only one watchdog hold the lock' {
    Enter-WatchLock $lock 180 | Should Be $true
    Enter-WatchLock $lock 180 | Should Be $false
    Exit-WatchLock $lock
    Enter-WatchLock $lock 180 | Should Be $true
    Exit-WatchLock $lock
  }

  It 'records a refused connection with elapsed time' {
    $check = Invoke-HealthCheck 'http://127.0.0.1:1/health' 2
    $check.ok | Should Be $false
    ($check.kind -eq 'refused' -or $check.kind -eq 'timeout' -or $check.kind -eq 'error') | Should Be $true
    $check.detail | Should Match 'elapsedMs='
  }

  It 'counts a 503 busy reply as a failed check' {
    $port = Get-FreePort
    $server = Start-HealthServer $port '{"status":"busy"}' 503
    try {
      $check = Invoke-HealthCheck "http://127.0.0.1:$port/health" 5
      $check.ok | Should Be $false
      $check.kind | Should Be 'busy'
      $check.detail | Should Match 'status=busy'
    } finally {
      Stop-HealthServer $server
    }
  }

  It 'records a health timeout with elapsed time' {
    $port = Get-FreePort
    $dirJs = Join-Path $env:TEMP ('dc-slow-' + [guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Force -Path $dirJs | Out-Null
    $js = Join-Path $dirJs 'server.js'
    @"
const http = require('http');
http.createServer((req, res) => {
  setTimeout(() => { res.writeHead(200); res.end('{\"status\":\"ok\"}'); }, 4000);
}).listen($port, '127.0.0.1');
"@ | Set-Content -Path $js -Encoding ASCII
    $proc = Start-Process -FilePath 'node' -ArgumentList $js -PassThru -WindowStyle Hidden
    Start-Sleep -Seconds 1
    try {
      $check = Invoke-HealthCheck "http://127.0.0.1:$port/health" 1
      $check.ok | Should Be $false
      $check.kind | Should Be 'timeout'
      $check.elapsedMs | Should BeGreaterThan 500
    } finally {
      Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
      Remove-Item -Recurse -Force -Path $dirJs -ErrorAction SilentlyContinue
    }
  }
}

Describe 'watchdog script actions' {
  function New-WatchOut {
    $dir = Join-Path $env:TEMP ('dc-watch-run-' + [guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    return $dir
  }

  It 'logs the failure reason and does not kill a live API below the threshold' {
    $out = New-WatchOut
    $log = Join-Path $out 'HEALTH_LOG.md'
    $started = Join-Path $out 'started.txt'
    $port = Get-FreePort
    $server = Start-HealthServer $port '{"status":"nope"}' 500
    try {
      $code = Invoke-Watchdog @{
        USAGE_OUT_DIR = $out
        PGCR_HEALTH_URL = "http://127.0.0.1:$port/health"
        PGCR_WATCH_KILL_PORT = "$port"
        PGCR_START_CMD = "echo started> `"$started`""
        PGCR_WATCH_FAIL_THRESHOLD = '3'
        PGCR_WATCH_TIMEOUT_SEC = '5'
        PGCR_WATCH_GRACE_SEC = '0'
      }
      $code | Should Be 1
      $text = Get-Content -Raw $log
      $text | Should Match 'health FAILED'
      $text | Should Match 'kind=http'
      $text | Should Match 'fails=1 threshold=3'
      $text | Should Match 'action=none'
      $text | Should Match 'consecutive threshold not reached'
      (Get-Process -Id $server.proc.Id -ErrorAction SilentlyContinue) | Should Not BeNullOrEmpty
      Test-Path $started | Should Be $false
    } finally {
      Stop-HealthServer $server
    }
  }

  It 'does not kill a listener that is not the API' {
    $out = New-WatchOut
    $log = Join-Path $out 'HEALTH_LOG.md'
    $port = Get-FreePort
    $listener = [System.Net.HttpListener]::new()
    $listener.Prefixes.Add("http://127.0.0.1:$port/")
    $listener.Start()
    try {
      $code = Invoke-Watchdog @{
        USAGE_OUT_DIR = $out
        PGCR_HEALTH_URL = "http://127.0.0.1:$port/health"
        PGCR_WATCH_KILL_PORT = "$port"
        PGCR_START_CMD = "echo started"
        PGCR_WATCH_FAIL_THRESHOLD = '2'
        PGCR_WATCH_TIMEOUT_SEC = '5'
        PGCR_WATCH_GRACE_SEC = '0'
      }
      $code | Should Be 1
      $text = Get-Content -Raw $log
      $text | Should Match 'listener is not the API'
      $text | Should Match 'action=none'
      $listener.IsListening | Should Be $true
    } finally {
      $listener.Stop()
      $listener.Close()
    }
  }

  It 'starts the API when nothing is listening and verifies health' {
    $out = New-WatchOut
    $log = Join-Path $out 'HEALTH_LOG.md'
    $port = Get-FreePort
    $serverDir = Join-Path $out 'api'
    New-Item -ItemType Directory -Force -Path $serverDir | Out-Null
    $js = Join-Path $serverDir 'server.js'
    @"
const http = require('http');
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{\"status\":\"ok\"}');
}).listen($port, '127.0.0.1');
"@ | Set-Content -Path $js -Encoding ASCII
    $cmd = Join-Path $out 'start-api.cmd'
    "@echo off`r`nnode `"$js`"`r`n" | Set-Content -Path $cmd -Encoding ASCII
    try {
      $code = Invoke-Watchdog @{
        USAGE_OUT_DIR = $out
        PGCR_HEALTH_URL = "http://127.0.0.1:$port/health"
        PGCR_WATCH_KILL_PORT = "$port"
        PGCR_START_CMD = "`"$cmd`""
        PGCR_WATCH_TIMEOUT_SEC = '5'
        PGCR_WATCH_VERIFY_SEC = '15'
        PGCR_WATCH_GRACE_SEC = '0'
      }
      $text = Get-Content -Raw $log
      $text | Should Match 'action=start'
      $text | Should Match 'start issued'
      $text | Should Match 'restart verified'
      $code | Should Be 0
    } finally {
      Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine -like "*$serverDir*" } | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
      }
    }
  }

  It 'restarts a live API after the consecutive threshold' {
    $out = New-WatchOut
    $log = Join-Path $out 'HEALTH_LOG.md'
    $statePath = Join-Path $out 'HEALTH_WATCH_STATE.json'
    @{ fails = 2; lastStartUnix = 0 } | ConvertTo-Json -Compress | Set-Content -Path $statePath -Encoding UTF8
    $port = Get-FreePort
    $bad = Start-HealthServer $port '{"status":"nope"}' 500
    $serverDir = Join-Path $out 'api'
    New-Item -ItemType Directory -Force -Path $serverDir | Out-Null
    $js = Join-Path $serverDir 'server.js'
    @"
const http = require('http');
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{\"status\":\"ok\"}');
}).listen($port, '127.0.0.1');
"@ | Set-Content -Path $js -Encoding ASCII
    $cmd = Join-Path $out 'start-api.cmd'
    "@echo off`r`nnode `"$js`"`r`n" | Set-Content -Path $cmd -Encoding ASCII
    try {
      $code = Invoke-Watchdog @{
        USAGE_OUT_DIR = $out
        PGCR_HEALTH_URL = "http://127.0.0.1:$port/health"
        PGCR_WATCH_KILL_PORT = "$port"
        PGCR_START_CMD = "`"$cmd`""
        PGCR_WATCH_FAIL_THRESHOLD = '3'
        PGCR_WATCH_TIMEOUT_SEC = '5'
        PGCR_WATCH_VERIFY_SEC = '15'
        PGCR_WATCH_GRACE_SEC = '0'
      }
      $text = Get-Content -Raw $log
      $text | Should Match 'action=kill\+start'
      $text | Should Match 'fails=3 threshold=3'
      $text | Should Match 'restart verified'
      (Get-Process -Id $bad.proc.Id -ErrorAction SilentlyContinue) | Should BeNullOrEmpty
      $code | Should Be 0
    } finally {
      Stop-HealthServer $bad
      Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine -like "*$serverDir*" } | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
      }
    }
  }

  It 'does not kill the listener when PGCR_WATCH_KILL_PORT is not set' {
    $out = New-WatchOut
    $log = Join-Path $out 'HEALTH_LOG.md'
    $statePath = Join-Path $out 'HEALTH_WATCH_STATE.json'
    @{ fails = 2; lastStartUnix = 0 } | ConvertTo-Json -Compress | Set-Content -Path $statePath -Encoding UTF8
    $port = Get-FreePort
    $server = Start-HealthServer $port '{"status":"nope"}' 500
    $marker = Join-Path $out 'start-only.txt'
    try {
      $code = Invoke-Watchdog @{
        USAGE_OUT_DIR = $out
        PGCR_HEALTH_URL = "http://127.0.0.1:$port/health"
        PGCR_WATCH_KILL_PORT = ''
        PGCR_START_CMD = "echo started> `"$marker`""
        PGCR_WATCH_FAIL_THRESHOLD = '3'
        PGCR_WATCH_TIMEOUT_SEC = '5'
        PGCR_WATCH_VERIFY_SEC = '5'
        PGCR_WATCH_GRACE_SEC = '0'
      }
      $text = Get-Content -Raw $log
      $text | Should Match 'PGCR_WATCH_KILL_PORT not set'
      $text | Should Not Match 'action=kill\+start'
      (Get-Process -Id $server.proc.Id -ErrorAction SilentlyContinue) | Should Not BeNullOrEmpty
      Test-Path $marker | Should Be $true
      $code | Should Be 1
    } finally {
      Stop-HealthServer $server
    }
  }

  It 'does not start again during the startup grace period' {
    $out = New-WatchOut
    $log = Join-Path $out 'HEALTH_LOG.md'
    $port = Get-FreePort
    $statePath = Join-Path $out 'HEALTH_WATCH_STATE.json'
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    @{ fails = 2; lastStartUnix = $now } | ConvertTo-Json -Compress | Set-Content -Path $statePath -Encoding UTF8
    $marker = Join-Path $out 'grace-start.txt'
    $code = Invoke-Watchdog @{
      USAGE_OUT_DIR = $out
      PGCR_HEALTH_URL = "http://127.0.0.1:$port/health"
      PGCR_WATCH_KILL_PORT = "$port"
      PGCR_START_CMD = "echo started> `"$marker`""
      PGCR_WATCH_GRACE_SEC = '120'
      PGCR_WATCH_TIMEOUT_SEC = '5'
    }
    $code | Should Be 1
    $text = Get-Content -Raw $log
    $text | Should Match 'startup grace'
    $text | Should Match 'action=none'
    Test-Path $marker | Should Be $false
  }

  It 'skips a second run while the lock is held' {
    $out = New-WatchOut
    $log = Join-Path $out 'HEALTH_LOG.md'
    $lock = Join-Path $out 'HEALTH_WATCH.lock'
    Enter-WatchLock $lock 180 | Should Be $true
    try {
      $code = Invoke-Watchdog @{
        USAGE_OUT_DIR = $out
        PGCR_HEALTH_URL = 'http://127.0.0.1:1/health'
        PGCR_START_CMD = 'echo started'
        PGCR_WATCH_TIMEOUT_SEC = '5'
      }
      $code | Should Be 0
      $text = Get-Content -Raw $log
      $text | Should Match 'another watchdog holds the lock'
    } finally {
      Exit-WatchLock $lock
    }
  }

  It 'resets the consecutive count after a successful health check' {
    $out = New-WatchOut
    $log = Join-Path $out 'HEALTH_LOG.md'
    $port = Get-FreePort
    $server = Start-HealthServer $port '{"status":"ok"}' 200
    $statePath = Join-Path $out 'HEALTH_WATCH_STATE.json'
    @{ fails = 2; lastStartUnix = 0 } | ConvertTo-Json -Compress | Set-Content -Path $statePath -Encoding UTF8
    try {
      $code = Invoke-Watchdog @{
        USAGE_OUT_DIR = $out
        PGCR_HEALTH_URL = "http://127.0.0.1:$port/health"
        PGCR_WATCH_KILL_PORT = "$port"
        PGCR_WATCH_TIMEOUT_SEC = '5'
        PGCR_WATCH_GRACE_SEC = '0'
      }
      $code | Should Be 0
      $saved = Get-Content -Raw $statePath | ConvertFrom-Json
      $saved.fails | Should Be 0
      (Get-Content -Raw $log) | Should Match 'health ok'
    } finally {
      Stop-HealthServer $server
    }
  }
}
