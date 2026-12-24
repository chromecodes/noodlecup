---
name: noodlecup-orchestration
description: Coordinate parallel agents safely with file locks, 3-way handovers, delegated tickets, and isolated git worktrees via noodlecup-orchestration MCP tools.
---

# Noodlecup Orchestration Playbook

Use orchestration tools whenever more than one agent or thread may touch the same repository:

1. **Check before editing shared files:** Call `lock_read` to inspect active locks on a project or path.
2. **Acquire before writing:** Call `lock_acquire` for each file you plan to edit in a shared checkout.
3. **Never clobber a locked file:** If another ticket holds the lock, submit your proposed file content via `lock_edit_temp` so the 3-way handover engine merges or surfaces a clean conflict.
4. **Release when finished:** Call `lock_release` once your edit is committed or handed over.
5. **Delegate parallel slices:** Call `delegate_task` with an explicit `projectId` and `workspaceMode` (`"worktree"` for independent edits/builds, `"shared"` only for disjoint files or read-only checks).
6. **Isolate colliding work:** Call `worktree_handoff` to promote an active ticket from a shared checkout to its own git worktree before continuing.
