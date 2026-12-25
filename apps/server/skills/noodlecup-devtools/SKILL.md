---
name: noodlecup-devtools
description: Run compact build/test/typecheck checks, inspect read-only SQLite schemas/queries, check env key names, smoke-test deployments, manage local services and schedules, check Docker, request secrets safely, and save durable project memories.
---

# Noodlecup DevTools Playbook

1. **Checks:** Call `run_checks` instead of dumping huge raw build/test stdout into context.
2. **Database:** Call `db_schema` first, then `db_query_readonly` (strict read-only, capped at 100 rows).
3. **Environment & secrets:** Call `env_check` to see present/missing key names without ever exposing secret values. When a secret is missing, call `request_secret` (value is entered by the user in Settings, never in chat or SQLite).
4. **Services, Docker & Deploy:** Call `service_status` for local ports, `service_control` to list/start/stop/restart or read managed service logs, `docker_status` / `docker_logs` (honest `available:false` when docker is absent), `http_request` for loopback endpoints, and `deploy_smoke` for preview URLs.
5. **Schedules:** Use `schedule_task` to list, create (cron or one-time `runAt`), or cancel scheduled prompts.
6. **Git/PRs:** Use `git_pr` actions for status, checks, comments, `pr_create`, `pr_merge` (requires `confirm:true`), `ci_logs`, `ci_rerun`, and `link_issue` — never `--force` or auto-merge.
7. **Memory:** Search with `memory_search` (summaries only), expand with `memory_get`, and save durable lessons with `memory_save` (never store secrets).
