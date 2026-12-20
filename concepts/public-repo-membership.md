# Public Repo Problem — Membership Can't Be Git Access

> Concept phase. A correction to org-connection.md. That doc offered mechanism A
> ("git-remote-as-org: access to the remote = membership"). The user correctly
> points out this fails for a **public repo**: anyone can read it, so remote access
> cannot be the membership gate. This doc works through what breaks and how
> membership must be re-grounded. Cross-references org-connection.md,
> org-stages-chaos-and-enterprise.md (open-source chaos zone), distribution-plan.md.

## The problem, stated precisely

org-connection.md's mechanism A said: *"Access to the remote = membership."* That
assumes the remote is **private** — you're only a member if the forge lets you in.

But the chaos zone is explicitly the **open-source** shape (org-stages-chaos-and-
enterprise.md: "a bunch of developers doing a project, let's an open source
project"). Open-source repos are **public**. And for a public repo:

- **Anyone can read/clone it.** Read access is universal.
- **Remote access proves nothing about membership.** A passerby, a bot, and a core
  member all have identical read access.
- **"Access to the remote = membership" is false.** It would make every person on
  earth a member.

So the membership gate cannot be git access. Something else must define who is *in*
the org.

```openui-lang
root = Stack([
  intro,
  diagram,
  note
])

intro = Callout("error", "Public repo breaks 'remote access = membership'", "In a public repo everyone has read access, so git access cannot gate membership. Membership must be defined by something other than remote access.")

diagram = Diagram("flowchart TD\n  P[Public repo]\n  R[Read access: EVERYONE]\n  Q{Who is a member?}\n  G[Git access CANNOT answer this]\n  M[Manifest / membership record MUST]\n  P --> R --> Q\n  Q --> G\n  Q --> M")

note = TextContent("Git access answers 'can you read the code.' It cannot answer 'are you in the org.' Those are now separate questions, and only the second one defines membership.")
```

## What this actually changes

The fix is to **separate two things org-connection.md had conflated:**

1. **Repo access** — who can read/write the code. In a public repo: read = everyone,
   write = a small set (the forge's collaborators).
2. **Org membership** — who is *in the org*, i.e. who Noodlecup treats as a
   coordinated member whose actions count.

In a **private** repo these roughly coincide (forge access ≈ membership), which is
why mechanism A worked there. In a **public** repo they diverge completely, and
membership must be established independently of the forge.

**The manifest (mechanism C) becomes the real answer, and it was always the better
one.** org-connection.md already leaned toward C; the public-repo case makes it
mandatory rather than optional. Mechanism A is demoted from "a candidate" to "the
substrate, but not the membership gate."

## How membership works in a public repo

Membership is defined by the **manifest**, not by the forge. Concretely:

1. **The repo is public.** Anyone can read it. That's fine and expected.
2. **Membership is a manifest entry.** To be a member, you (or an existing member)
   add an entry to the org manifest in the repo. The manifest is the membership
   record, independent of who the forge lets in.
3. **Read access ≠ membership.** A passerby can read the code but is not a member.
   Noodlecup only treats manifest members as coordinated operators.
4. **Write access is a separate, forge-level thing.** Pushing to the repo is
   controlled by the forge (collaborators, branch protection) — that's about *code
   write*, not *org membership*. A member might not have push access; a
   non-member might (in weird cases). They're orthogonal.

```openui-lang
root = Stack([
  table,
  note
])

table = Table([
  Col("Question", ["Can you read the code?", "Are you in the org?", "Can you push to the repo?", "Does Noodlecup treat you as a member?"], "string"),
  Col("Determined by", ["Repo visibility (public = yes)", "Manifest entry", "Forge collaborator status", "Manifest entry"], "string"),
  Col("In public repo", ["Everyone", "Only manifest members", "Forge collaborators only", "Only manifest members"], "string")
])

note = TextContent("Membership is the manifest, full stop. Repo visibility and forge write-access are separate concerns that Noodlecup reads but does not conflate with membership.")
```

## The hard part: authorizing manifest entries in a public repo

Here's the new problem the public repo creates. If the manifest lives *in the
public repo*, and anyone can read it, then:

- **Anyone can propose a manifest edit** (open a PR adding themselves).
- **Who decides if a manifest entry is legitimate?** In a private repo, the forge
  gated this (only collaborators could push). In a public repo, the manifest is
  public and editable by outsiders via PR.

So membership needs an **acceptance rule** that doesn't rely on forge access. Options:

```openui-lang
root = Stack([
  intro,
  table,
  note
])

intro = Callout("warning", "Manifest edits need an acceptance rule", "In a public repo, anyone can PR a manifest change. Membership needs a rule for which entries count, independent of forge access.")

table = Table([
  Col("Acceptance rule", ["Self-assert (anyone adds self)", "Existing-member approval", "Signed by a known key", "Threshold / quorum of members"], "string"),
  Col("How it works", ["You add yourself; you're a member", "An existing member approves your entry", "Your entry is signed by a key already trusted", "K members must sign off"], "string"),
  Col("Security", ["None — anyone can join", "Trust existing members", "Cryptographic", "Cryptographic + social"], "string"),
  Col("Fits chaos zone?", ["Yes — matches 'open'", "Yes — light gatekeeping", "Maybe — needs key infra", "Heavy for chaos"], "string")
])

note = TextContent("The chaos zone default is likely self-assert or existing-member approval — trust-based, matching the flat/open posture. Signed/threshold rules are the seam toward enterprise, not the chaos default.")
```

The chaos zone, being trust-based and open, would most naturally use **self-assert**
(you add yourself, you're a member — matching "anyone can join") or **existing-member
approval** (light gatekeeping). The signed/threshold options are the seam toward
enterprise's verified membership, not the chaos default.

**The honest tension:** in a public repo with self-assert membership, membership is
*soft* — it's a claim, not a verified fact. That's consistent with the chaos zone's
trust-based posture (we already accepted "self-asserted membership is fine for
coordination, not security"). But it means Noodlecup's notion of "member" in a
public repo is **advisory for coordination**, not a security boundary. Security still
comes from the forge (who can push) and the "never break main" invariant (what can
land), not from membership.

## What still protects the project (since membership is soft)

This is the key reassurance: **membership being soft does not make the project
unsafe**, because protection comes from elsewhere:

1. **The forge controls code writes.** Only collaborators can push to protected
   branches. A non-member can't push bad code even if they "read the manifest."
2. **"Never break main" is the real gate.** Main only accepts verified changes
   (org-stages-chaos-and-enterprise.md). Whether the author is a "member" or not,
   the change must pass verification to land. Membership doesn't bypass this.
3. **Failure routing works on branches.** Bad changes bounce to their owning branch
   regardless of the author's membership status.

So membership is about **coordination** (who Noodlecup treats as an operator, whose
`actorId` is attributed, who can use the board/channel), **not about security.**
Security is the forge + the verification gate. This is actually a cleaner separation
than conflating membership with access.

## Revised connection model

Putting it together, the revised org-connection answer:

```openui-lang
root = Stack([
  revised,
  note
])

revised = Callout("success", "Revised: manifest membership, independent of repo visibility", "Membership is defined by the org manifest, not by git/forge access. In a public repo, read access is universal and proves nothing; membership is a manifest entry accepted by a trust rule (self-assert or member approval in chaos). Security comes from the forge and the never-break-main gate, not from membership.")

note = TextContent("Mechanism A (git access) is demoted to substrate-only. Mechanism C (manifest) is the membership gate. Membership is advisory for coordination; security is separate. This works for both public and private repos.")
```

- **Substrate:** the git repo (public or private) holds the work state.
- **Membership:** the manifest, accepted by a trust rule. Independent of repo
  visibility.
- **Identity:** stable member ids in the manifest (as before).
- **Authorization to act in Noodlecup:** manifest membership.
- **Security:** the forge (code writes) + never-break-main (what lands) — separate
  from membership.

This model works **identically for public and private repos**, which is a bonus:
the chaos zone doesn't have to care whether the repo is public. Membership behaves
the same either way.

## What this changes in org-connection.md

- Mechanism A ("git-remote-as-org") is **demoted**: the remote is the substrate, but
  access to it is *not* membership.
- Mechanism C (manifest) is **promoted to the membership gate** — mandatory, not
  optional.
- A new concern is added: **manifest acceptance rule** (who decides entries are
  legitimate), since public repos let anyone propose edits.
- Membership is explicitly **advisory for coordination, not a security boundary** —
  security is the forge + verification gate.

## Open questions added

87. **Manifest acceptance rule:** what's the chaos-zone default — self-assert,
    existing-member approval, or something else? Can a project choose?
88. **Membership vs forge write-access:** how does Noodlecup relate manifest
    membership to the forge's collaborator list — does it read it, ignore it, or
    reconcile them?
89. **Public-repo manifest edits:** when an outsider PRs a manifest change, how is
    it reviewed/rejected so membership isn't trivially gamed?
90. **Advisory vs enforced membership:** is manifest membership enforced anywhere in
    Noodlecup (e.g. only members can use the board/channel), or purely advisory?
91. **Private vs public parity:** confirm the membership model behaves identically
    for public and private repos, so the chaos zone doesn't branch on repo visibility.