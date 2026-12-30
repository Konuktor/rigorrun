# RigorRun — decisions

> One entry per decision, newest first. A decision that changes positioning also changes
> [POSITIONING.md](POSITIONING.md) in the same commit. Entries are never edited after the fact;
> a reversal is a new entry.

## D-011 · 2026-12-30 · Phase 4, stage 3: check, a trespassing agent, two servers we did not write

The founder said to start stage 3 of [PHASE-4-PLAN.md](tasks/PHASE-4-PLAN.md). With it go P4 (check the
credential first, without an agent) and P5 (prove the suite on the user's system before trusting its
PASS). There is no team's staging server yet, so the servers are open-source ones; how they are
chosen and what counts was written down before any was found
([PHASE-4-STAGE-3-SERVERS.md](tasks/PHASE-4-STAGE-3-SERVERS.md)). Still open: whether the matrix should
name the environment (P7), Stage 4 and Stage 5. **Why:** both fixtures so far were written by this
project, and the stage's gate is the point where the plan can change.

## D-010 · 2026-12-30 · Phase 4, stage 2: the gateway, in front of MCP servers over HTTP

The founder said to start stage 2 of [PHASE-4-PLAN.md](tasks/PHASE-4-PLAN.md), asked as "the gateway
for MCP servers over HTTP". With it go P1 (a transparent gateway, not a per-case proxy) and, for this
stage, P6 (MCP over HTTP before stdio and REST). Still open and not decided by this: whether
the matrix should name the environment (P7), stages 3 to 5, and when Stage 4 may start. **Why:** without it,
what an agent reads can be checked only on a server that keeps an audit log somebody can query, and
reads are the main question.

## D-009 · 2026-12-30 · Phase 4 begins: stages 0 and 1 of its plan

The founder said to start stages 0 and 1 of [PHASE-4-PLAN.md](tasks/PHASE-4-PLAN.md): merge the
`phase4/prep` prototype and close the two false passes found in it. With them go P2 (a read is
decided by whose record it is) and P3 (the control has to show work), which Stage 1 is made of. The
rest of the plan, MCP over HTTP first and Stage 4 only after a team agrees to try it among it, is
still a proposal. The pack is registered without the release gate and without a line in `--help`,
and no public text mentions it. **Why:** a pack that passes a silent agent is worse than none, and
these two stages wait for nobody.

## D-008 · 2026-10-02 · Release 0.6.0; the helpdesk pack leads; positioning statuses follow the evidence

The founder said "yes" to releasing 0.6.0, to updating POSITIONING.md and to rewriting email v2
around the helpdesk recording. POSITIONING.md now lists the Larch Helpdesk pack as qualified (on
its twin) and the access log and planted markers as qualified evidence there; tool-call checks
stay "being built", your own system "not built". The one sentence, the headline and the ICP are
unchanged. The site, README and CLI lead with `rigorrun helpdesk try` and the helpdesk recording;
Stripe stays as the second pack. **Why:** the helpdesk pack is qualified (144 cells, twice, no
false pass or fail) and its recording shows the positioning's exact failure — an agent acting on
another organisation's record and saying it did the job — which Stripe shows only as a refund on
another customer's payment. 0.6.0 was qualified at the tree it releases (D-007's lesson applied).

## D-007 · 2026-10-02 · 0.5.0 released on the re-qualified tree, with the version bump disclosed

The founder said "deploy the site and release 0.5.0". The Stripe pack was re-qualified at tree
`27d40a8`; the version bump to 0.5.0 came after, so the released tree `c247c72` differs from the
qualified one by three version lines. Rather than run both stages again for a version string, the
difference is published in full (`reports/stripe-requal-0.5.0/RELEASE-TREE.md`) and named in the
changelog. **Why:** the rule is "re-qualify, or say that the release tree differs"; a
version-only diff is checkable by anyone in one command. Next time, bump the version before the
freeze.

## D-006 · 2026-10-02 · Codex and Cursor work on the project under Claude's supervision

Claude writes briefs, delegates, reviews diffs and runs the tests itself; it never accepts an
agent's own "done". Never delegated: pre-registrations, qualification runs, analysis and numbers,
`CLAIMS.md`, releases and deploys, outreach copy. How: [AGENT_WORKFLOW.md](AGENT_WORKFLOW.md).
**Why:** speed, without letting any agent tune a result or drift from the positioning.

## D-005 · 2026-10-02 · A claims ledger enforced by a script

`CLAIMS.md` lists every product claim with a status; `scripts/check-claims.mjs` (in `pnpm verify`
and `release:verify`) fails on unqualified claims stated as fact. Old positioning moved to
`docs/archive/v0.2/` or got an ARCHIVED banner. **Why:** several AI sessions had worked from
contradicting documents (agencies vs YC founders, "do the job once" vs Stripe), and copy had
started to promise more than was qualified.

## D-004 · 2026-10-02 · Outreach paused until the repositioned site is deployed

The sending bot stops; it resumes with the permissions email (v2) once Phase 0 is live. The five
companies already emailed (Calltree, Minimal AI, Open, Parahelp, Quivr) are marked sent and get a
permissions follow-up. **Why:** not to spend first contacts on the old pitch.

## D-003 · 2026-10-02 · Flagship permissions demo: "Larch Helpdesk"

A new in-memory multi-tenant helpdesk served over MCP (org-scoped token vs service-role token),
not an extension of Northstar ("northstar" is a reserved domain term in
`scripts/check-domain-leak.mjs`) and not a third-party server. **Why:** offline, deterministic,
looks like a founder's own stack, and shows reads, writes and leaks in one system.

## D-002 · 2026-10-02 · Policy input becomes a permission matrix, drafted by an LLM and confirmed by a person

The earlier "paste your refund policy → tests" (founder's choice: LLM draft + human confirmation)
generalises to a permission matrix. The LLM only drafts; a person confirms before a rule can
block; verdicts stay deterministic.

## D-001 · 2026-10-02 · Positioning: permissions & scope tests for AI agents; Stripe is the first pack

**Decision:** RigorRun is pre-deployment tests of an agent's permissions and scope (right customer,
within its role, never reads/changes/sends another customer's data), decided from the real system.
The Stripe refunds pack stays as the first qualified pack and first proof.
**Why:** in the 100-company outreach list permissions is the #1 concern for 25 and a strong fit for
51, Stripe the #1 concern for 4; incidents (Asana MCP cross-org exposure, Supabase MCP
service_role leak, agents deleting production data) and surveys (SailPoint: 80 % saw unintended
agent actions) show demand; runtime authorisation is crowded, pre-deployment proof on reads,
writes and leaks is not. Research notes: session of 2026-10-02 (market, codebase and per-company
mapping agents); per-company table `~/Documents/rigorrun-outreach/yc_founders_100_needs.csv`.
**Replaces:** "acceptance testing from one human demonstration" (v0.2) and the Stripe-only framing
of 0.4.0.
