# API health watchdog

`scripts/watchdog-api.ps1` checks `GET /health` and restarts the API only after repeated failures. It writes `HEALTH_LOG.md` and keeps the consecutive-failure count in `HEALTH_WATCH_STATE.json` beside that log. A lock file, `HEALTH_WATCH.lock`, stops two runs from starting the API together.

## Checks

- `/health` timeout defaults to 45 seconds (`PGCR_WATCH_TIMEOUT_SEC`).
- A restart needs 3 consecutive failed checks (`PGCR_WATCH_FAIL_THRESHOLD`, allowed 2 or 3). A 200 with `status: ok` resets the count. A 503 with `status: busy` counts as a failure.
- Before any kill, the script records whether port 3001 has a listener, whether that process is alive, and whether it is the node API (`server.js`).
- Nothing listening: start the API. No kill.
- API listening, threshold not reached: log and leave it running.
- Listener is not the API: do not kill it. Exit non-zero.
- A kill happens only when `PGCR_WATCH_KILL_PORT` is set. Without that variable, a restart logs and starts only.
- After a start, failed checks during the startup grace period (`PGCR_WATCH_GRACE_SEC`, default 120) are logged and do not restart.
- After a start, the script polls `/health` for up to `PGCR_WATCH_VERIFY_SEC` (default 90) and logs `restart verified` or `restart NOT verified`. If nothing is listening, it retries the start once.

## Why a restart can lag the "start issued" line

The health task starts the API with `schtasks /Run`. `Start-Process` returns as soon as that command is launched, and the log line `start issued` means only that. If the API task is still marked running, Task Scheduler's IgnoreNew policy makes `/Run` do nothing. Killing the node listener does not by itself prove the task has ended: the `start-api` wrapper stays alive until node exits. The older process watchdog only runs `schtasks /Run` on its own offset and does not check health.

On 26 Dec 2026 the health watchdog logged `start issued` at 9:06:16 PM, and the new API process appeared at 9:09:07 PM. The code supports two explanations: the 9:06 start did not take because the API task still counted as running, or the start raced a process that had not yet released the port. The process watchdog's 9:09 PM slot is the remaining scheduled start that matches the new process time. Task history was not available, so which of those starts actually created the process cannot be proven from the logs alone.

## Recommended task settings

Do not change these from this repo. On the API host:

- Health watchdog: every 5 minutes, `MultipleInstances` IgnoreNew, `PGCR_WATCH_KILL_PORT=3001`.
- Process watchdog: every 5 minutes, offset from the health watchdog, action `schtasks /Run` only.
- API task: `MultipleInstances` IgnoreNew, so a second `/Run` cannot start a second copy while the first is still running.
