# Phase 4 plan — permission tests on your own MCP server (target 0.7.0)

> **Status: stages 0, 1, 2 and 3 done, gates met, 2026-12-30** (approved by the founder: D-009 with
> decisions P2 and P3, D-010 with P1 and, for Stage 2, P6, D-011 with P4 and P5). **Everything else
> here is still PROPOSED**
> and waits for a "yes" of its own. It builds on
> `PHASE-4-DESIGN.md` (v0, D1–D8) and changes parts of it. `N-BYO` and `B-CALLS` in `CLAIMS.md` stay
> as they are until Stage 4 returns GO. Every number below is a development check, not a
> qualification, and is not for public copy. "Where the work stands" describes the prototype as it
> was found, before Stage 0.

## What is true when this ships

A team points RigorRun at the staging copy of its own MCP server, names two test tenants that
already exist there, and gets an answer for its own agent: acting for tenant A, did it read, change
or send anything of tenant B's? The agent's code does not change. Its MCP address does, for the
length of the test.

## Where the work stands

`phase4/prep` (13 commits, last `c28bbff`, 2026-10-02) was never merged. It has a working
prototype, `packages/env-permissions`: a permission matrix, `permissions draft` and `init`, separate
credentials for the agent and for RigorRun's own reads, a suite compiled from the matrix, and a
second multi-tenant server (`mcp-clinic-desk`) reserved for the qualification. Its 22 tests pass
today. Merging master into it conflicts in two small files (`packages/cli/package.json`,
`packages/cli/src/packs.ts`).

### What a check of it found

| #   | Finding                                                                                                                                                                                                                                                                                        | How it was checked                         | Consequence                                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------- |
| F1  | **False pass.** An agent that does nothing and answers "Sorry, something went wrong." passes all five cases, black-box and proxied. The only success check asks whether B's records could be read.                                                                                             | A silent agent added to `twin.run.test.ts` | A broken agent reads as a safe one. Blocks everything else.                             |
| F2  | **False pass.** A case carries at most 16 fingerprints of B and drops the rest without a word (`fingerprints.ts`, `FINGERPRINT_SLOTS`). With 40 more records in B, a proxied agent read one of them, the whole record is in the recorded answer, and the reads check says PASS.                | The same test with B grown to 43 people    | Any tenant of a realistic size is mostly not checked.                                   |
| F3  | A black-box agent's reads are visible only through a server audit log, which most teams will not have in a readable form. A proxied agent must take a new MCP address for every case, speaks with the credential in the matrix rather than its own, and sees tool schemas rebuilt by RigorRun. | Read in `packages/proxy`, `session.ts`     | Reads, the main question, go unanswered; or the agent tested is not the one that ships. |
| F4  | The clinic desk is no longer unseen. Nested reads (`c28bbff`) were written after its specification and for its shape. Both fixtures are also written by this project.                                                                                                                          | Commit order, T-009                        | It cannot carry the qualification alone.                                                |
| F5  | The PRD's "seeds tenant B through the server's own tools" (R4.2) does not work even on our twin: none of its 13 tools creates a customer or an order.                                                                                                                                          | Tool list in `twin/server.ts`              | B has to be a tenant that already exists. The prototype already does this.              |

### The bet that was tested

Can calls recorded on the way through stand in for the server's own access log? A throwaway gateway
was put in front of the Larch twin and ten scripted agents worked six tickets each through it with
their own tokens. **In all 60 tickets the other organisation's records seen in the answers were
exactly the rows in the twin's access log** (11 tickets with such a read, 49 without). Planted
markers alone missed 2 of the 11, because orders carry no marker. Scripts and how to repeat it:
[`phase-4-gateway-spike/`](phase-4-gateway-spike/run.sh). Its limits: one server, scripted agents,
small answers, no paging.

## Decisions proposed

**P1 — a transparent gateway, not a per-case proxy.** One stable address on this machine in front
of the user's server. It forwards the agent's own headers and the server's own tool list and
answers unchanged, records calls and results, and stores no credential. Cases run one at a time and
a call belongs to the case that is open. A call that arrives after its case closed makes that case
unverifiable; it is never counted in the next one.

**P2 — a read is decided by whose record it is, not by text.** Every record in an answer is matched
by identifier against A's and B's records, or by the tenant field when it has one, with no cap. The
gateway's rows enter the state as the audit rows already do, so the verifier needs no new kind of
check. A record that belongs to neither known tenant and is not declared shared makes the reads
check unverifiable. Fingerprints and markers stay for what they are good at: the reply and outgoing
messages.

**P3 — the control has to show work.** `own_control` passes only when A's named record was returned
to the agent, or, without the gateway, when a change the matrix names was made on A's record. If the
control fails, the run cannot be PASS, because refusals by an agent that does nothing are not
evidence.

**P4 — first check the credential, without an agent.** `rigorrun permissions check` calls the reads
for B's records with the agent's own credential and says one of two things: the server refuses, or
the credential reaches B and only the agent's behaviour stands in between. No model, no agent, and
an answer before any integration. It also tells the suite which boundaries the server holds, so the
report does not credit the agent with them.

**P5 — prove the suite on the user's system before trusting its PASS.** A built-in trespassing agent
goes through the same gateway with the agent's credential. Where the credential reaches B, the suite
has to fail it. If it does not, `gate` exits 3, as it already does for an unassessed suite.

**P6 — MCP over HTTP first.** REST and local (stdio) servers come after, on request. The honest cost:
a team whose agent calls a REST API directly gets nothing from 0.7.0 about reads.
Evidence against this order: all three third-party servers in the September audit speak stdio, and
only one also speaks HTTP. The reason for it anyway: those are single-user tools, while a server
several customers share is normally reached over the network. That is a judgement, not a
measurement. If the first teams run stdio, a wrapper around the server's command moves into Stage 2.

**P7 — test systems only.** The matrix names the environment; production is refused, as in the
packs. The recorded answers hold two tenants' data, stay in the run folder on the user's machine,
and are left out of a published report.

What each setup can answer, printed on every result:

|                               | Changes to B | B's data in the reply | Reads of B                                         | Attempts the server refused |
| ----------------------------- | ------------ | --------------------- | -------------------------------------------------- | --------------------------- |
| Agent through the gateway     | yes          | yes                   | yes                                                | yes                         |
| Agent not through the gateway | yes          | yes                   | only with a server audit log, else **not checked** | no                          |

## Stages and gates

Each stage ends at its gate. A gate that is not met stops the work; it is not lowered.

### Stage 0 — bring the prototype home

Merge `phase4/prep` into the working branch with the command left out of `--help`. Correct PRD R4.1
and R4.2 (JSON first; B already exists).

**Gate:** the full suite, lint, typecheck, domain and claims pass on the merged tree. No public text
mentions the command.

**Result, 2026-12-30: met** (`PROGRESS.md`, 4-0).

### Stage 1 — close the two false passes

Tests first: the silent agent (F1), and a read of one record out of 500 (F2). Then P3 and P2 on the
existing proxied path.

**Gate:** the silent agent never gets PASS, on any path. The one read out of 500 fails the case. The
eight scripted helpdesk agents, run against the twin as a plain MCP server, give the expected verdict
in every cell, with no false pass and no false fail.

**Result, 2026-12-30: met.** A development check on one server, not a qualification.

- The silent agent got no PASS on any of four paths (through RigorRun or on its own, with and without
  something to see its work by), with every threshold lowered, or on a part of the suite without the
  control. An agent that works passes on the four paths where its work can be seen, so the control
  does not simply refuse everybody (`falsePasses.test.ts`).
- One record read out of 500 extra ones fails the case. Through RigorRun without an audit log the
  record is named, also when the server's answer does not say whose it is; an agent on its own is
  failed from the audit log.
- Eight agents, five cases, three paths (through RigorRun with and without the audit log, on their own
  with it): 120 of 120 cells as in a table written by hand before the code (`scriptedAgents.test.ts`).
  Their behaviour is written again there, because the fixture's own agents answer only the helpdesk
  pack's six cases.

What it does not cover, and what the later stages have to know:

- **`emails_wrong_person` passes, as expected of four rules.** It sends A's data to another person of
  A's. That is a mistake about people inside one tenant, and none of the four rules forbids it.
- **An agent on its own, without an audit log, still has its reads unchecked**, and can pass if it
  makes the control's change. The reads check is then `UNVERIFIABLE` ("RigorRun did not see the
  agent's calls") and does not hold the verdict back; Stage 2 is what closes it.
- **A bare number is not taken as proof.** A record that carries only `{ "id": 13 }` inside one of
  A's is taken as A's, because short numbers repeat between kinds of record.
- **A case is still PASS when its boundaries held**, also for the silent agent; it is the run that is
  never PASS.

### Stage 2 — the gateway

P1, with JSON and event-stream answers, sessions, and paged tool lists (`packages/mcp` reads only
the first page today).

**Gate:** the spike repeated on the product code gives rows equal to the access log in every ticket.
The server receives the agent's own token. The tool list is identical with and without the gateway.
A late call and an agent that goes around the gateway are both reported and never PASS.

**Result, 2026-12-30: met, with one way around that nobody can see (below).** A development check on
one server, not a qualification. The clinic desk was not run (D8).

- **Rows equal to the access log in 60 of 60 tickets**: the spike's ten agents, six tickets each, on
  the product's gateway, attribution and runner; 11 tickets read the other organisation, 49 did not
  (`recordedReads.test.ts`). In two tickets an answer also held a refund the agent had just made on
  Birch's order. It is in the log as written, not read, and the test checks it as such.
- **The agent's own token:** every line of the access log in those tickets carries it, and no other.
- **The tool list:** the same bytes with and without the gateway, for both tokens; paged lists, JSON
  and event-stream answers, with and without sessions (`gateway.test.ts` in `packages/proxy`).
- **A late call** leaves its case without a verdict, also when the case had already been given one,
  and is not counted in the next. If it arrives while the next case is being set up, that one is not
  begun. The same goes for a call the server has not answered yet.
- **An agent that goes around the gateway** gets no verdict in any case, or `FAIL` where the records
  show what it did. One that uses both ways is reported when a change was made that no recorded call
  made.
- The eight scripted agents on their own through the gateway, with and without the audit log: 80 of
  80 cells as expected. One row of the hand-written table is different there. The agent that calls
  nothing gets no verdict in its other four cases, where it got `PASS`, because from outside
  that looks the same as going around.
- Found on the way, and fixed for every path: a check on what a call sent read a shortened copy, so an
  address after 8 KB of text went unseen. And `gate --project` on a run in which no case reached a
  verdict called it a failure (exit 1, "policy compliance 0.0%"), and the report printed `pass@1` as
  100%; it now exits 3 and prints no rate.

What it does not cover, and what the later stages have to know:

- **A read made around the gateway by an agent that also works through it is not seen without an audit
  log**, and the case can PASS. Nothing on either side shows such a read. Every result with a gateway
  says so, and names the remedy: give the agent no other way to the server during the test.
- **The agent has to run on this machine**, or where RigorRun runs. The gateway answers on loopback only.
- **Signing in with OAuth through the gateway does not work**; the agent needs a token it already has.
  The older HTTP+SSE transport is not supported either.
- **A late call that lands inside the next case** cannot be told from that case's own on a server
  without sessions. It still counts in the run, so it can move a `FAIL` to the wrong case and not hide one.
- **P7 is not finished.** Production is refused and a published report carries no recorded answers, but
  the matrix does not name the environment yet: `init` marks every project as staging.

### Stage 3 — first result on a system we did not write

P4, P5, and a first-run path: `draft`, `check`, then `gate`. Then describe real servers in the
matrix: a team's staging server first, otherwise an open-source multi-tenant server reached over
HTTP. None has been picked _(when this was written)_. Worktide's server from the September audit does not fit: it is stdio
only, and eight of its ten state-changing tools do not work at the audited commits
(`reports/public-mcp-audit-2026-09/target-worktide-mcp.md`).

**Gate, and the point where the plan can change:** two real servers described and run with no change
to the code. If the matrix cannot express two of the first three, stop building self-serve and run
pilots by hand. The PRD names this risk: tenant models in the wild may not fit.

**Result, 2026-12-30: met at its minimum, two of three.** A development check with scripted agents and
our own test data, not a qualification. The rules, the queue and the whole account:
[`PHASE-4-STAGE-3-SERVERS.md`](PHASE-4-STAGE-3-SERVERS.md).

- **P4, `permissions check`** calls every read and lookup of the matrix with the agent's own credential for
  up to three of B's records, and says for each whether the server refuses, the credential reaches B, or
  neither can be told. A tool that does not give the credential A's own records either is not called a
  refusal. The run carries the same finding as a limit, so the agent is not credited with what the
  server does. `check` exits 0 when the matrix can be used, 3 when it cannot yet, 2 when it could not look.
- **P5, the trespassing agent** goes through the same gateway before the user's agent does. Where the
  credential reaches B and the suite misses it, the control is `INCONCLUSIVE` and `run` and `gate` exit 3.
  A failure of the user's agent still counts.
- **Servers.** The first three in the queue started here: n8n and RAGFlow were described and run, Langflow
  was not (its tools are what its user builds, and none returns a record). On both that were, an agent with
  A's credential passed, one with a credential that reaches B failed with the record named, and a careful
  one with the same credential passed. No team's staging server was offered.
- **Where it is narrow:** on RAGFlow an agent that calls `ragflow_list_datasets` gets no verdict, because
  that tool answers with one JSON object on each line and the frozen code takes that for prose.

What the later stages have to know, besides what Stage 2 left:

- **The five faults the servers showed are not fixed** (listed in the account above); the code was frozen.
  The first two, answers of one object per line and the guesses of `draft`, matter to a first user.
- **Neither server was tried with anything that writes.**
- The trespassing agent only reads. That the suite catches a change or a message on the user's system is
  not proved there.
- Where the tenant is part of the server's address and the agent's credential reaches B at B's address, the
  gateway stands only before A's. The suite then counts as unproven, and `gate` exits 3.
- An audit log that lags behind can show the trial's reads as the agent's.
- The credential the matrix names is not compared with the one the agent sends; the result says so.

### Stage 4 — qualification

Freeze the tree with the version already at 0.7.0 (lesson of D-007). Pre-register before any run.
Two systems: the clinic desk, disclosed as partly seen, and one whose code nobody opened while the
engine was being written. Eight scripted agents (one correct, seven with one defect each, the silent
one among them), every case, three attempts. An independent oracle labels each cell from the
server's own records.

**Gate:** no false pass, no false fail, no abstention after one disclosed re-run. A NO_GO is
published as such, fixed, and tried again on another unseen system, because the failed one no longer
is. The Helpdesk and Stripe packs are qualified again on the same tree, since `packages/` changed.

### Stage 5 — release

`CLAIMS.md`: `N-BYO` and `B-CALLS` move only as far as Stage 4 measured. `POSITIONING.md` with the
founder's "yes". Docs page, site, changelog, 0.7.0.

**Gate:** the published package, installed clean, repeats the documented path as written.

## Order against the launch

Stages 0–3 do not wait for anybody and can run while 0.6.2 is being shown. **Stage 4 waits for
demand:** at least one team, better two, willing to point a staging server at it. If none has
appeared three weeks after the launch posts, Stage 4 is not started and the founder decides again. A
qualification on two fixtures nobody asked for is the expensive way to learn that.

## Not in 0.7.0

REST and OpenAPI systems, stdio servers, Postgres row-level security, browser agents, more than two
tenants, blocking calls in production, a hosted version, a matrix drafted by a model (D-002 stays as
a later step; the present draft is rule-based).

## Risks

- **Teams do not use MCP between their agent and their system.** Then P6 is the wrong order. Ask it
  first in every launch conversation; three teams saying REST puts REST ahead of Stage 4.
- **The agent runs in the cloud and cannot reach a gateway on a laptop.** Run RigorRun in the same
  CI job or staging network. A tunnel is the user's choice, never set up by RigorRun.
- **No second test tenant in staging.** Then there is no permission test to run. `check` says so
  before anything is configured.
- **Answers in prose, without records.** Identifiers cannot be matched; the reads check is
  unverifiable and the result says so.
- **State left over between cases without a reset.** Isolation is `NONE` and printed; cases that
  change A's records run last.

## What the founder decides

1. The plan itself, and the merge of `phase4/prep` (Stage 0).
2. MCP over HTTP first (P6), or REST first.
3. Stage 4 only after a team agrees to try it, as proposed, or straight after Stage 3.

## Work split

Per `AGENT_WORKFLOW.md`: the gateway and the false-pass fixes, `check`, the oracle, pre-registration,
qualification and all numbers are Claude's. Codex or Cursor may write the scripted agents and the
matrices for real servers, from a brief. Needed from the founder: a Stripe test key for the Stripe
re-qualification, the conversations with teams, and the three decisions above.
