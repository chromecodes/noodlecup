---
name: noodlecup-devtools
description: Run compact build/test/typecheck checks, inspect read-only SQLite schemas/queries, check env key names, smoke-test deployments, manage local services and schedules, check Docker, request secrets safely, and save durable project memories.
---

# Noodlecup DevTools Playbook

1. **Checks:** Call `run_checks` instead of dumping huge raw build/test stdout into context.
2. **Database:** Call `db_schema` first, then `db_query_readonly` (strict read-only, capped at 100 rows).
3. **Environment & secrets:** Call `env_check` to see present/missing key names without ever exposing secret values. When a secret is missing, call `request_secret` (value is entered by the user in Settings, never in chat or SQLite).
4. **Services, Docker, Kubernetes & Deploy:** Call `service_status` for local ports, `service_control` to list/start/stop/restart or read managed service logs, `docker_status` / `docker_logs` / `docker_compose_status` (read-only), `docker_compose_action` (requires `confirm:true`), `k8s_pods` / `k8s_logs` / `k8s_events` / `k8s_rollout_status` (honest `available:false` when `docker`/`kubectl` is absent), `http_request` for loopback endpoints, and `deploy_smoke` for preview URLs.
5. **Processes & tmux:** Use `processes_list` to inspect managed services, detached terminals, and Noodlecup `tmux` sessions with honest PID-tree RSS memory and CPU %, and `process_read` to inspect recent scrollback or pane output.
6. **Schedules:** Use `schedule_task` to list, create (cron or one-time `runAt`), or cancel scheduled prompts.
7. **Git/PRs & Push Watch:** Use `git_pr` actions for status, checks, comments, `pr_create`, `pr_merge` (requires `confirm:true`), `ci_logs`, `ci_rerun`, and `link_issue` — never `--force` or auto-merge. Use `watch_pull_request`, `unwatch_pull_request`, and `list_watched_pull_requests` for state-transition wakeup alerts.
8. **Visuals & Plugins:** Use `html_preview` (bounded `<= 512 KB`, sandboxed CSP) and `html_render` (PNG screenshot when Chromium is available) for HTML/chart artifacts. Use `plugin_scaffold` to scaffold declarative or approval-gated code plugins.
9. **Memory:** Search with `memory_search` (summaries only), expand with `memory_get`, and save durable lessons with `memory_save` (never store secrets).
