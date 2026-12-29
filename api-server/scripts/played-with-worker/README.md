# Played With summary worker

Builds precomputed Played With summaries one account at a time so the site never runs a live
multi-minute band scan. Played With stays hidden on the site; this only fills the store.

- **Queue:** `PLAYED_WITH_SUMMARY_DIR/queue.json` (worker-owned). Seeds (`seeds.json`, priority 0) go first,
  then accounts requested through `POST /played-with/stats` (priority 10, arrival order). A lookup with no
  summary appends the membership ids to `requests.jsonl` and returns `202 { pending: true, position }`.
- **Store:** `summaries/<sorted ids joined by +>.json` (top `PLAYED_WITH_SUMMARY_PARTNERS`, default 1000).
- **Refresh:** when nothing is pending, the oldest summary past `PLAYED_WITH_REFRESH_HOURS` (default 168)
  is checked; it is rebuilt only if the account has a newer instance id in the archive.
- **Recovery:** `run-worker.cmd` restarts the worker 30 s after any exit; the scheduled task
  (`install-task.ps1`) starts it at boot and Task Scheduler restarts the supervisor if it dies.
  An item left `running` by a crash is retried (max 3 attempts, then `failed`; a new lookup re-queues it).
- **Logs:** `worker.log`, JSON lines with the account key, games, partners and ms. No visitor data.
- **Needs:** the archive API (`PLAYED_WITH_SUMMARY_API`) up for activity lists, and the index drives mounted.
- **Over-cap dungeon times:** the API writes its detail roots and their instance-id ranges to
  `PLAYED_WITH_SUMMARY_DIR/d2-detail-roots.json` after startup and the worker reads them there, so the worker needs no
  `GAP_INDEX_*` lines. Restart the API before the worker when deploying, and wait for the file to list `ranges`.
  Each game is read only from the root that holds its id. Without that file the worker asks Bungie, using
  `BUNGIE_API_KEY` or `BUNGIE_API_KEY_FILE`. The step stops after 60 s per build; the rest stay pending and retry.
  Raids and dungeons with more than 15 distinct players are dropped without a time lookup.
- **D2 social parity rebuild:** after deploying the #220 social hash rule, restart this worker so live
  roster scans use the new filter. Then **stop the worker** before
  `node scripts/rebuild-played-with-d2-social.mjs --apply`, and start it again after the rebuild finishes.
  `--apply` needs a Bungie API key. If Bungie fill is skipped or fails, the previous summary is restored
  and that membership id is not marked completed.
  Detect-only (`node scripts/rebuild-played-with-d2-social.mjs`) can run while the worker is stopped or idle.
  The script is manual, resumable, and never started by the API or this worker.
- Runs on the home PC for now; move to the OptiPlex with the indexes (same env file, re-run install-task.ps1).
