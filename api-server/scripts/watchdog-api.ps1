# Restart the staging/home API if /health fails. No visitor data.
# Env: PGCR_HEALTH_URL, PGCR_START_CMD, USAGE_OUT_DIR,
#      PGCR_WATCH_FAIL_THRESHOLD (2-3, default 3), PGCR_WATCH_TIMEOUT_SEC (default 45),
#      PGCR_WATCH_GRACE_SEC (default 120), PGCR_WATCH_VERIFY_SEC (default 90),
#      PGCR_WATCH_KILL_PORT, PGCR_WATCH_LOCK_STALE_SEC (default 180)

function Get-WatchEnvInt([string]$Name, [int]$Fallback, [int]$Min, [int]$Max) {
  $raw = [Environment]::GetEnvironmentVariable($Name)
  $n = 0
  if (-not [int]::TryParse($raw, [ref]$n)) { $n = $Fallback }
  if ($n -lt $Min) { $n = $Min }
  if ($n -gt $Max) { $n = $Max }
  return $n
}

function Get-WatchPaths {
  $out = if ($env:USAGE_OUT_DIR) { $env:USAGE_OUT_DIR } else { 'D:\DestinyChronicleDB\usage' }
  return @{
    Out = $out
    Log = (Join-Path $out 'HEALTH_LOG.md')
    State = (Join-Path $out 'HEALTH_WATCH_STATE.json')
    Lock = (Join-Path $out 'HEALTH_WATCH.lock')
  }
}

function Write-WatchLog([string]$Log, [string]$Line) {
  Add-Content -Path $Log -Value $Line
}

function Read-WatchState([string]$Path) {
  $state = @{ fails = 0; lastStartUnix = 0 }
  if (-not (Test-Path $Path)) { return $state }
  try {
    $json = Get-Content -Raw -Path $Path | ConvertFrom-Json
    if ($json.fails -ne $null) { $state.fails = [int]$json.fails }
    if ($json.lastStartUnix -ne $null) { $state.lastStartUnix = [int64]$json.lastStartUnix }
  } catch {}
  return $state
}

function Write-WatchState([string]$Path, [int]$Fails, [int64]$LastStartUnix) {
  $body = @{ fails = $Fails; lastStartUnix = $LastStartUnix } | ConvertTo-Json -Compress
  Set-Content -Path $Path -Value $body -Encoding UTF8
}

function Get-HealthPort([string]$HealthUrl) {
  try {
    $uri = [Uri]$HealthUrl
    if ($uri.Port -gt 0) { return $uri.Port }
  } catch {}
  return 3001
}

function Get-PortListener([int]$Port) {
  $rows = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
  if (-not $rows -or $rows.Count -eq 0) {
    return @{ listening = $false; pid = 0; name = ''; alive = $false; isApi = $false }
  }
  $owning = [int]$rows[0].OwningProcess
  $proc = Get-Process -Id $owning -ErrorAction SilentlyContinue
  if (-not $proc) {
    return @{ listening = $true; pid = $owning; name = ''; alive = $false; isApi = $false }
  }
  $isApi = $false
  if ($proc.ProcessName -eq 'node') {
    try {
      $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId = $owning").CommandLine
      if ($cmd -and ($cmd -match 'server\.js')) { $isApi = $true }
    } catch {
      $isApi = $false
    }
  }
  return @{
    listening = $true
    pid = $owning
    name = [string]$proc.ProcessName
    alive = $true
    isApi = $isApi
  }
}

function Invoke-HealthCheck([string]$Url, [int]$TimeoutSec) {
  $started = Get-Date
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec $TimeoutSec
    $elapsed = [int]((Get-Date) - $started).TotalMilliseconds
    $statusValue = ''
    if ($r.Content -match '"status"\s*:\s*"([^"]+)"') { $statusValue = $Matches[1] }
    $ok = ($r.StatusCode -eq 200 -and $statusValue -eq 'ok')
    $kind = if ($ok) { 'ok' } elseif ($r.StatusCode -eq 503 -and $statusValue -eq 'busy') { 'busy' } else { 'http' }
    return @{
      ok = $ok
      kind = $kind
      http = [int]$r.StatusCode
      status = $statusValue
      elapsedMs = $elapsed
      detail = "http $($r.StatusCode) status=$statusValue elapsedMs=$elapsed"
    }
  } catch {
    $elapsed = [int]((Get-Date) - $started).TotalMilliseconds
    $resp = $_.Exception.Response
    if ($resp -and $resp.StatusCode) {
      $code = [int]$resp.StatusCode
      $body = ''
      try {
        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
        $body = $reader.ReadToEnd()
        $reader.Close()
      } catch {}
      $statusValue = ''
      if ($body -match '"status"\s*:\s*"([^"]+)"') { $statusValue = $Matches[1] }
      $kind = if ($code -eq 503 -and $statusValue -eq 'busy') { 'busy' } else { 'http' }
      return @{
        ok = $false
        kind = $kind
        http = $code
        status = $statusValue
        elapsedMs = $elapsed
        detail = "http $code status=$statusValue elapsedMs=$elapsed"
      }
    }
    $msg = [string]$_.Exception.Message
    $kind = 'error'
    if ($msg -match 'timed out|timeout') { $kind = 'timeout' }
    elseif ($msg -match 'actively refused|connection refused|Unable to connect') { $kind = 'refused' }
    return @{
      ok = $false
      kind = $kind
      http = 0
      status = ''
      elapsedMs = $elapsed
      detail = "$kind elapsedMs=$elapsed"
    }
  }
}

function Enter-WatchLock([string]$LockPath, [int]$StaleSec) {
  if (Test-Path $LockPath) {
    $stale = $true
    try {
      $lock = Get-Content -Raw -Path $LockPath | ConvertFrom-Json
      $owner = Get-Process -Id ([int]$lock.pid) -ErrorAction SilentlyContinue
      # A live owner keeps the lock. One run can outlast the old 180s timeout
      # while it checks, kills, and verifies the API.
      if ($owner) { $stale = $false }
    } catch {}
    if (-not $stale) { return $false }
    Remove-Item -Force -Path $LockPath -ErrorAction SilentlyContinue
  }
  $body = @{ pid = $PID; unix = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() } | ConvertTo-Json -Compress
  try {
    $stream = [System.IO.File]::Open($LockPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Close()
    return $true
  } catch {
    return $false
  }
}

function Exit-WatchLock([string]$LockPath) {
  Remove-Item -Force -Path $LockPath -ErrorAction SilentlyContinue
}

function Test-ApiNodeRunning {
  $nodes = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue)
  foreach ($node in $nodes) {
    if ($node.CommandLine -and ($node.CommandLine -match 'server\.js')) { return $true }
  }
  return $false
}

function Start-ApiProcess([string]$StartCmd) {
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', $StartCmd -WindowStyle Hidden
}

function Wait-HealthOk([string]$Url, [int]$TimeoutSec, [int]$BudgetSec) {
  $started = Get-Date
  while (((Get-Date) - $started).TotalSeconds -lt $BudgetSec) {
    $check = Invoke-HealthCheck $Url ([Math]::Min(15, $TimeoutSec))
    if ($check.ok) {
      return @{ ok = $true; elapsedSec = [int]((Get-Date) - $started).TotalSeconds }
    }
    Start-Sleep -Seconds 2
  }
  return @{ ok = $false; elapsedSec = [int]((Get-Date) - $started).TotalSeconds }
}

function Get-WatchDecision {
  param(
    [bool]$HealthOk,
    [bool]$Listening,
    [bool]$Alive,
    [bool]$IsApi,
    [int]$Fails,
    [int]$Threshold,
    [bool]$InGrace
  )
  if ($HealthOk) { return 'ok' }
  if ($Listening -and $Alive -and -not $IsApi) { return 'foreign' }
  if ($InGrace) { return 'grace' }
  if (-not $Listening) { return 'start' }
  if ($Fails -lt $Threshold) { return 'wait' }
  if ($Listening -and $Alive -and $IsApi) { return 'restart' }
  return 'start'
}

if ($env:PGCR_WATCH_DOTSOURCE -eq '1') { return }

$health = if ($env:PGCR_HEALTH_URL) { $env:PGCR_HEALTH_URL } else { 'http://127.0.0.1:3001/health' }
$start = $env:PGCR_START_CMD
$paths = Get-WatchPaths
New-Item -ItemType Directory -Force -Path $paths.Out | Out-Null
$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
$threshold = Get-WatchEnvInt 'PGCR_WATCH_FAIL_THRESHOLD' 3 2 3
$timeoutSec = Get-WatchEnvInt 'PGCR_WATCH_TIMEOUT_SEC' 45 5 120
$graceSec = Get-WatchEnvInt 'PGCR_WATCH_GRACE_SEC' 120 0 600
$verifySec = Get-WatchEnvInt 'PGCR_WATCH_VERIFY_SEC' 90 5 180
$staleSec = Get-WatchEnvInt 'PGCR_WATCH_LOCK_STALE_SEC' 360 30 900
$mayKill = [bool]$env:PGCR_WATCH_KILL_PORT
$port = if ($mayKill) { [int]$env:PGCR_WATCH_KILL_PORT } else { Get-HealthPort $health }

if (-not (Enter-WatchLock $paths.Lock $staleSec)) {
  Write-WatchLog $paths.Log "- $stamp health check skipped; another watchdog holds the lock; action=none"
  exit 0
}

$exitCode = 1
try {
  $state = Read-WatchState $paths.State
  $check = Invoke-HealthCheck $health $timeoutSec
  $listener = Get-PortListener $port
  $nowUnix = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  $inGrace = ($state.lastStartUnix -gt 0) -and (($nowUnix - $state.lastStartUnix) -lt $graceSec)

  if ($check.ok) {
    Write-WatchState $paths.State 0 $state.lastStartUnix
    Write-WatchLog $paths.Log "- $stamp health ok"
    $exitCode = 0
  } else {
    $fails = [int]$state.fails + 1
    Write-WatchState $paths.State $fails $state.lastStartUnix
    $decision = Get-WatchDecision -HealthOk:$false -Listening:$listener.listening -Alive:$listener.alive -IsApi:$listener.isApi -Fails $fails -Threshold $threshold -InGrace:$inGrace
    $who = if ($listener.listening) { "listener pid=$($listener.pid) name=$($listener.name) alive=$($listener.alive) api=$($listener.isApi)" } else { 'listener none' }
    $reason = "health FAILED kind=$($check.kind) $($check.detail) fails=$fails threshold=$threshold $who"

    if ($decision -eq 'foreign') {
      Write-WatchLog $paths.Log "- $stamp $reason action=none; listener is not the API"
    } elseif ($decision -eq 'grace') {
      Write-WatchLog $paths.Log "- $stamp $reason action=none; startup grace ${graceSec}s"
    } elseif ($decision -eq 'wait') {
      Write-WatchLog $paths.Log "- $stamp $reason action=none; consecutive threshold not reached"
    } elseif (-not $start) {
      Write-WatchLog $paths.Log "- $stamp $reason action=none; no PGCR_START_CMD set"
    } else {
      if ($decision -eq 'restart' -and $mayKill) {
        Write-WatchLog $paths.Log "- $stamp $reason action=kill+start"
        if ($listener.pid -gt 0) {
          Stop-Process -Id $listener.pid -Force -ErrorAction SilentlyContinue
        }
        $deadline = (Get-Date).AddSeconds(20)
        while ((Get-Date) -lt $deadline) {
          $again = Get-PortListener $port
          if (-not $again.listening) { break }
          Start-Sleep -Milliseconds 400
        }
      } elseif ($decision -eq 'restart') {
        Write-WatchLog $paths.Log "- $stamp $reason action=start; PGCR_WATCH_KILL_PORT not set"
      } else {
        Write-WatchLog $paths.Log "- $stamp $reason action=start"
      }

      $before = Get-PortListener $port
      if ($mayKill -and ($before.listening -or (Test-ApiNodeRunning))) {
        Write-WatchLog $paths.Log "- $stamp start skipped; API process or listener still present; action=none"
      } else {
        Start-ApiProcess $start
        $startedUnix = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        Write-WatchState $paths.State 0 $startedUnix
        Write-WatchLog $paths.Log "- $stamp start issued"

        $verified = Wait-HealthOk $health $timeoutSec $verifySec
        if ($verified.ok) {
          Write-WatchLog $paths.Log "- $stamp restart verified elapsedSec=$($verified.elapsedSec)"
          $exitCode = 0
        } else {
          $still = Get-PortListener $port
          if (-not $still.listening -and -not (Test-ApiNodeRunning)) {
            Start-ApiProcess $start
            Write-WatchLog $paths.Log "- $stamp start retried; nothing listening on $port"
            $verified = Wait-HealthOk $health $timeoutSec $verifySec
            if ($verified.ok) {
              Write-WatchLog $paths.Log "- $stamp restart verified elapsedSec=$($verified.elapsedSec)"
              $exitCode = 0
            }
          }
          if ($exitCode -ne 0) {
            Write-WatchLog $paths.Log "- $stamp restart NOT verified elapsedSec=$($verified.elapsedSec)"
          }
        }
      }
    }
  }
} finally {
  Exit-WatchLock $paths.Lock
}
exit $exitCode


