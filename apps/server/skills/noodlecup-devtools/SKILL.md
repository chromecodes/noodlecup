---
name: noodlecup-devtools
description: Run compact build/test/typecheck checks, inspect read-only SQLite schemas/queries, check env key names, smoke-test deployments, and save durable project memories.
---

# Noodlecup DevTools Playbook

1. **Checks:** Call `run_checks` instead of dumping huge raw build/test stdout into context.
2. **Database:** Call `db_schema` first, then `db_query_readonly` (strict read-only, capped at 100 rows).
3. **Environment:** Call `env_check` to see present/missing key names without ever exposing secret values.
4. **Services & Deploy:** Call `service_status` for local ports, `http_request` for loopback endpoints, and `deploy_smoke` for preview URLs.
5. **Memory:** Search with `memory_search` (summaries only), expand with `memory_get`, and save durable lessons with `memory_save` (never store secrets).
