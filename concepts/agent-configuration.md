# Agent Configuration — Harnesses, Profiles, Credentials

> Planning concept. Feeds open question #3 (provider bridge contract) and the
> "harness selector" feature. See ../research/plan.md and research.md 3.4.

## Feature goal

Let the user configure **multiple agent profiles**. Each profile pins a
**harness** (Claude Code, Codex, Pi, Antigravity, any ACP agent) plus an
**auth method** (API key or sign-in, whatever that harness uses). Two or more
profiles may share the same harness but carry **different credentials** — and
this applies to **every** harness that has accounts, not just key-based ones:

- **Pi** — several API keys (work / personal / a client's key).
- **Antigravity** — several **Google accounts**, each possibly on a **different
  plan** (free / Pro / Ultra), so quota and model access differ per profile.
- **Codex** — several **ChatGPT logins** (or API keys), each with its own plan
  and rate limits.
- **Claude Code** — several accounts (OAuth sign-in or API keys), each with its
  own tier.

A thread spawns against a **profile**, never a bare harness. The unit of
configuration is a *separate instance* — its own agent with its own identity —
and the same harness binary can back many of them running side by side.

## The core distinction

A harness is a *type*. A profile is an **independent instance** — its own
running agent, its own identity, its own credential home. Keep them separate or
everything downstream tangles.

```
Harness (type)       = the code + the protocol it speaks + its config schema
  └── Profile        = a separate INSTANCE: harness + its own sign-in/key + model + env
        └── Thread   = profile + worktree + prompt/history
```

**A profile is not a login you switch between — it is a separate agent that
exists on its own.** Two Claude profiles are two independent Claude Code
instances; two Antigravity profiles are two independent `agy` instances, each
with its own account and credential dir. They coexist and run side by side;
nothing is shared, nothing is flipped.

Consequences of this split:
- Reuse: one harness *bridge*, many independent *instances* per harness.
- Auth is per-instance, so credential isolation is automatic and permanent.
- The harness selector becomes an **instance picker**, not a tool picker.
- **Plan/tier is a property of the instance**, because two instances of the same
  harness on two accounts can have different models, quota, and limits. The
  picker shows it; routing/failure logic can respect it.

## Multiple independent instances is the norm

Most harness users run more than one account. Noodlecup treats "N separate
instances of one harness" as the default shape:

| Harness | Each instance carries | What differs per instance |
|---|---|---|
| Pi | its own API key | key, and whatever billing/tier it maps to |
| Antigravity | its own Google sign-in (`agy acp --login`) | **plan tier** → quota, model access |
| Codex | its own ChatGPT login (or API key) | **plan tier** → rate limits, models |
| Claude Code | its own OAuth account / API key | **tier** → limits, model availability |

What this means in practice:

1. **Instances are isolated at the process level.** Each profile launches its
   own process of the harness binary with its **own credential home** (agy's
   `--gemini-dir` / `--app-data-dir`, a per-profile Codex home, a per-profile
   Claude credential store, a per-profile Pi key in env). Two instances never
   share state, so they cannot log each other out or collide.
2. **There is no account switching.** Once an instance is configured it is
   fixed. Signing a *new* instance in creates a new profile; it does not touch
   existing ones. Re-authenticating an instance (e.g. after logout) affects only
   that instance.
3. **Plan/identity is discovered once, then refreshed.** After an instance signs
   in, Noodlecup reads its account + tier + quota (agy `usage --json`, and the
   equivalents) and stores `planLabel` + a quota snapshot on that profile, so
   the picker can show "Pro — resets 3h" vs "Ultra" per instance.

## Configurator UX (the harness selector)

A guided flow: **pick harness → choose auth → supply credentials → name & test.**

```openui-lang
root = Stack([
  intro,
  flow,
  pickerCard
])

intro = Callout("info", "Configure separate instances, not raw harnesses", "Pick a harness, sign it in with its own account, name it. Each becomes an independent agent; threads then choose from the instance list.")

flow = Diagram("flowchart LR\n  A[Pick harness]\n  B[Choose auth method]\n  C[Supply credentials]\n  D[Test connection]\n  E[Name + save profile]\n  A --> B --> C --> D --> E")

pickerCard = Card([
  CardHeader("Profile picker (thread spawn) — grouped by harness, plan shown"),
  Table([
    Col("Profile", ["agy-work", "agy-personal", "codex-main", "codex-side", "claude-team", "pi-clientA"], "string"),
    Col("Harness", ["Antigravity", "Antigravity", "Codex", "Codex", "Claude Code", "Pi"], "string"),
    Col("Account / auth", ["Google A", "Google B", "ChatGPT acct 1", "ChatGPT acct 2", "OAuth account", "API key"], "string"),
    Col("Plan", ["Pro", "Ultra", "Plus", "Pro", "Team", "—"], "string"),
    Col("Quota", ["62% · 3h", "12% · 1d", "80% · 5h", "ok", "ok", "n/a"], "string")
  ])
])
```

The selector shows the **harness family** first, then the profiles under it, so
"two Antigravity accounts on different plans" or "three Pi keys" reads
naturally. Each row shows the discovered **plan** and a **quota/health** dot
(connected / needs sign-in / near-limit), so the user picks the right account
*and* sees which has headroom before a spawn fails.

## Per-harness auth methods

"Whatever the harness uses." Auth is a **per-harness capability the bridge
declares**, so the configurator renders the right form instead of hardcoding.

| Harness | Auth methods | How supplied | Storage | Multi-account isolation |
|---|---|---|---|---|
| Pi | API key | Paste key → env var the Pi loop reads | OS keychain (secret ref) | Per-profile env var |
| Claude Code | API key, or OAuth sign-in | Paste key, or run its login flow | Keychain / harness credential store | Per-profile credential store |
| Codex | ChatGPT sign-in, or API key | `codex` login, or key in env | Per-profile Codex home | Separate home dir per profile |
| Antigravity (`agy`) | Google sign-in | `agy acp --login` | Per-profile agy dirs | `--gemini-dir` / `--app-data-dir` per profile |
| Any ACP agent | Declared by the agent | Varies | Varies | Bridge-declared |

Two notes:
- **Each instance gets its own credential home, not just a token.** For
  agy/Codex the identity lives in a directory (cache, auth state), so each
  instance points its launch at its own dir. That is what makes two Google
  accounts, or two ChatGPT logins, run as two separate agents without either one
  logging the other out.
- **Plan is read after sign-in.** The auth descriptor includes a *discover*
  step: once an instance is signed in, query the harness for account + tier +
  quota (agy `usage --json`, and equivalents) and store `planLabel` on that
  profile.

Design rule: the bridge exposes an **auth descriptor** (method name, input
kind, where the credential lands, how to test it, how to discover account &
plan). The UI is generic over that descriptor, so adding a harness does not
require UI changes.

## Credential storage & isolation

- **Secrets never in the event log.** Threads append prompts, tool calls, and
  outputs. A credential must not ride into any event. Profiles store a
  **secret reference**, resolved at launch by the daemon.
- **OS keychain** (libsecret / Keychain / DPAPI) holds the secret; the DB
  (Drizzle) stores only `{ profileId, harnessId, authMethod, secretRef, ... }`.
- **Per-instance env scope.** When the daemon launches a harness instance, it
  injects only that instance's env (e.g. Pi's `*_API_KEY`), isolated from every
  other instance of the same harness. Same binary, different key, no cross-talk.
- **Sign-in creates a fixed instance.** Signing in produces one independent
  instance with its own credential home. There is no switching between them:
  each stays itself. Re-authenticating an instance updates only that instance;
  other instances of the same harness are untouched.

## Data model (draft)

```
Harness   { id, name, family, bridgeType: "acp" | "native",
            authMethods[], capabilities, usageProbe }
Profile   { id, harnessId, name, authMethod, secretRef,
            accountLabel, planLabel, quotaSnapshot,
            defaultModel, defaultReasoning, env{}, workdirPolicy,
            credentialDir, status }
Thread    { id, profileId, worktreeId, eventLogId, ... }
```

A thread references `profileId`, which is a fixed instance. An instance's
identity does not change under it: re-authenticating updates that instance's
credential only, and running threads keep the credential they launched with
until they restart. `accountLabel` / `planLabel` / `quotaSnapshot` are populated
by the bridge's discover step after sign-in and refreshed on demand.

## Open questions for the planning session

1. **Secret store:** OS keychain per host vs an encrypted blob in the DB.
   Keychain is safer but ties a profile to one host — does that fight teleport
   (session portability)? Likely: secrets stay host-local, only the *event log*
   travels, and a moved session re-authenticates on the target host.
2. **Auth descriptor schema:** exact shape a bridge returns so the UI stays
   generic. This is the front edge of the bridge contract (open q #3).
3. **Sign-in capture:** for OAuth harnesses, does Noodlecup drive the login flow
   in-app, or shell out to the harness's own login and detect success? (agy and
   Codex both have CLIs; Claude has an SDK login.)
4. **Quota/health surfacing:** each harness reports usage differently (agy
   `usage --json`, OpenCode DB read, etc.). Standardize a provider-usage
   interface so the picker's health dots work across harnesses.
5. **Profile sharing across hosts:** when a session teleports, the profile is
   re-selected on the target host by name/harness — confirm the mapping rule.
6. **Plan-aware routing:** since instances of the same harness can sit on
   different tiers, do we let routing/failure logic prefer an instance with
   headroom (e.g. bounce a rate-limited thread to an Ultra instance)? That turns
   multi-instance into a resilience feature, not just a convenience.
7. **Concurrent same-harness processes:** N instances of one harness = N
   processes of the same binary on one host. Confirm the daemon isolates them
   (separate credential dirs, ports, worktrees) with no shared-state collisions.

## Relationship to the bridge contract

Three pieces the configurator needs from the provider bridge:

1. **Auth descriptor** — how to authenticate (method, input kind, where the
   credential lands).
2. **Discover step** — after sign-in, how to read account identity, plan/tier,
   and quota.
3. **Launch spec** — env + args (and credential dir) to start the process
   authenticated as *this* profile.

Defining them here pulls open question #3 forward: the minimal bridge interface
must expose *how to authenticate*, *who am I signed in as*, and *how to launch
authenticated* — not just *how to stream events*. Harnesses that ship a clean
usage probe (agy's `usage --json`) make the discover step trivial; those that
don't need a bridge-specific probe, which is exactly the per-harness work the
research predicted for SDK-native harnesses.