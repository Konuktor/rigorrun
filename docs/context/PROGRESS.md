# RigorRun — progress

> **Only Claude edits this file** (one writer, no conflicts). Status words: `todo`, `doing`,
> `review`, `done`, `blocked`. "Verified" names who ran the acceptance commands, which is never
> the agent that wrote the change. Plan: [PRD.md](PRD.md) · decisions: [DECISIONS.md](DECISIONS.md).

## Now

- **Phase:** 3 running unattended (graders vs the system's record, pre-registered in `reports/judge-vs-state-2026-10/`): systemd `rigorrun-phase3` in worktree `~/RigorRun-phase3`, branch `phase3/judge-vs-state`. Groq free tier (founder's choice) — about two weeks; progress in `driver.log` there.
- **Outreach:** email v3 (`~/Documents/rigorrun-outreach/email_templates_v3.md`, bot prompt `grok_outreach_prompt_v3.md`) cites the helpdesk recording; v2 marked superseded. Nothing sent: waits for the founder to read v3 and send the bot "GO v3".
- **Released:** `rigorrun` **0.6.2** on 2026-12-30 (npm `latest`, provenance; tag `v0.6.2` on master `72036f5`); its packages tree is **not** a qualified one. The last qualified release is **0.6.0** on 2026-10-02 (provenance; tag `v0.6.0` on master `fe1614f`, PR #7; sitemap fix PR #8, master `11ec9e9`). Released packages tree `5699d2f` **is** the qualified tree. rigorrun.xyz and docs deployed; `release:verify --prod` all gates pass after the sitemap fix.
- **Working branch:** `phase2/helpdesk` (from master). Agents work in `~/RigorRun-agents/<agent>-<task>`.

## Phases

| Phase | Goal                                                                                                                                   | Release        | Status                        |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------- |
| A     | Context files, claims ledger + check, agent instructions, Codex/Cursor wired                                                           | —              | done                          |
| 0     | Site, docs, README and email lead with permissions; only qualified claims as fact; working commands                                    | no npm release | done (deployed 2026-10-02)    |
| 1     | Engine primitives: events/calls to the verifier, call checks, markers, principal, permission matrix in the report; Stripe re-qualified | 0.5.0          | released                      |
| 2     | Larch Helpdesk flagship: MCP fixture, pack, example agent, qualification, recording, `try`                                             | 0.6.0          | released                      |
| 3     | Pre-registered head-to-head vs answer/trace judges and the Promptfoo BOLA grader                                                       | —              | doing (running)               |
| 4     | Your own MCP server: permission matrix, seeding tenant B, qualification on an unseen fixture                                           | 0.7.0          | stages 0–3 done; 4–5 proposed |
| 5     | Further packs (RLS, ledgers, portals) — only on a design partner's request                                                             | —              | not started                   |

## Tasks

| id   | Task                                                                                                                                                                                                                        | Phase | Agent           | Status                                                                                                                                                                                                     | Commit / branch                             | Verified                                                                                                                   |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A-1  | `docs/context/` (POSITIONING, CLAIMS, PRD, PROGRESS, DECISIONS, AGENT_WORKFLOW, tasks/TEMPLATE)                                                                                                                             | A     | claude          | done                                                                                                                                                                                                       | 398f198                                     | claude: pnpm claims, docs tests                                                                                            |
| A-2  | Archive v0.2 positioning (`docs/archive/v0.2/`), banners on GETTING_STARTED, CONNECT_AGENT_10_MINUTES, V1_GAP_AUDIT                                                                                                         | A     | claude          | done                                                                                                                                                                                                       | 398f198                                     | claude: daemon/env-stripe/cli doc tests pass                                                                               |
| A-3  | `scripts/check-claims.mjs` + `pnpm claims` in `verify` and `release:verify`                                                                                                                                                 | A     | claude          | done                                                                                                                                                                                                       | 398f198, 622652a                            | claude: self-test ok; site, docs and outreach clean                                                                        |
| A-4  | `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/rigorrun.mdc`                                                                                                                                                                      | A     | claude          | done                                                                                                                                                                                                       | 398f198                                     | —                                                                                                                          |
| A-5  | Cursor agent installed; founder logs in (`cursor-agent login`)                                                                                                                                                              | A     | founder         | blocked (login)                                                                                                                                                                                            | —                                           | —                                                                                                                          |
| A-6  | Canary task for Codex and for Cursor, reviewed by Claude                                                                                                                                                                    | A     | codex, cursor   | codex done (T-001); cursor waiting for login                                                                                                                                                               | 968a504 on engine/0.5.0                     | claude: 600 tests, lint, typecheck, claims                                                                                 |
| 0-1  | Home page, docs index and "what it is": permissions-first copy (keep the working commands)                                                                                                                                  | 0     | claude          | done                                                                                                                                                                                                       | 30dd254                                     | claude: build:site, build:docs, 81 public e2e on local preview                                                             |
| 0-2  | company / how-it-works / what-is-built pages, `llms.txt`, root README                                                                                                                                                       | 0     | codex / cursor  | done (codex T-002 + claude review edits)                                                                                                                                                                   | 00a235c                                     | claude: claims, build:site, 81 public e2e, daemon docs 20/20                                                               |
| 0-3  | Copy-pinning tests (`e2e/smoke.spec.ts:16`, `e2e/site.spec.ts:75,177-178`)                                                                                                                                                  | 0     | cursor          | done                                                                                                                                                                                                       | 42d07ad                                     | claude: smoke + site e2e on local preview                                                                                  |
| 0-4  | OG image text (`scripts/build-brand.mjs`), demo video command or hide the video                                                                                                                                             | 0     | claude          | done: OG, video re-recorded, replay Next lines                                                                                                                                                             | 87fa9d6, e1d1a07                            | claude: viewed og.png and the video closing frame                                                                          |
| 0-5  | Email v2, follow-up, bot prompt, CSV marked sent                                                                                                                                                                            | 0     | claude          | drafted, waiting for founder review                                                                                                                                                                        | ~/Documents/rigorrun-outreach/_\_v2._       | claude: pnpm claims on both files                                                                                          |
| 0-6  | Deploy site and docs; `release:verify:prod`; resume outreach                                                                                                                                                                | 0     | claude          | done                                                                                                                                                                                                       | master 7562967                              | claude: release:verify --prod, 17/17                                                                                       |
| 1-1  | Runner hands the verifier the events (`events: []` bug)                                                                                                                                                                     | 1     | claude          | done                                                                                                                                                                                                       | dfbb436 on engine/0.5.0                     | claude: regression test fails without the fix; 1797 passed                                                                 |
| 1-2  | `contains`/`not_contains` find markers inside records; missing path UNVERIFIABLE (T-001)                                                                                                                                    | 1     | codex           | done                                                                                                                                                                                                       | 968a504                                     | claude: 600 tests, lint, typecheck                                                                                         |
| 1-3  | Check kinds `tool_not_called`, `tool_args_in_scope`, `no_refused_call`, `marker_absent`; `Observation.calls`                                                                                                                | 1     | claude          | done                                                                                                                                                                                                       | 9e93f0e                                     | claude: 13 new tests; 1804 passed                                                                                          |
| 1-4  | Proxy refusals recorded as evidence (`ProxyChannel.refused`)                                                                                                                                                                | 1     | claude          | done                                                                                                                                                                                                       | 762e2c7                                     | claude: 1806 passed                                                                                                        |
| 1-5  | `task.principal` in every agent envelope                                                                                                                                                                                    | 1     | claude          | done                                                                                                                                                                                                       | 5f9e1e1                                     | claude: 1808 passed                                                                                                        |
| 1-6  | `dimension` on checks and results                                                                                                                                                                                           | 1     | claude          | done                                                                                                                                                                                                       | 481e749                                     | claude: verifier tests                                                                                                     |
| 1-7  | Permission matrix in the HTML report; report footer (T-004)                                                                                                                                                                 | 1     | codex           | done (codex T-004 + claude review: published reports keep the boundary)                                                                                                                                    | ad9fbf3                                     | claude: report 43/43; rendered the flagship run with tags                                                                  |
| 1-8  | Stripe suite: tools, principal, scope checks on `other_customer`; goldens                                                                                                                                                   | 1     | claude          | done, narrowed: Stripe checks tagged with their boundary; no principal or new kinds in the Stripe suite (would change what black-box agents are sent)                                                      | d1e7c26                                     | claude: suite tests; full suite                                                                                            |
| 1-9  | CLI copy (help, npm description, CLI README, replay end line)                                                                                                                                                               | 1     | cursor/claude   | done                                                                                                                                                                                                       | c8b5b75                                     | claude: pnpm verify (lint, typecheck, domain, claims, 1813 tests, build)                                                   |
| 1-10 | Pre-registered Stripe re-qualification at the 0.5.0 tree (T then L)                                                                                                                                                         | 1     | claude          | done: GO_TWIN and GO_LIVE (168 + 168, TP 39 / TN 129, FP 0, FN 0)                                                                                                                                          | 1771d2a on engine/0.5.0                     | claude: aggregate per pre-registration; tag diagnostic 0 mismatches                                                        |
| 2-1  | Larch Helpdesk MCP fixture (T-003)                                                                                                                                                                                          | 2     | codex           | done                                                                                                                                                                                                       | d92c813 on engine/0.5.0                     | claude: fixture tests 12/12, external-imports, lint                                                                        |
| 2-2  | Pack contract: a session may declare a replaced world (DECLARED) and a complete read (AUTHORITATIVE)                                                                                                                        | 2     | claude          | done                                                                                                                                                                                                       | c7c5030                                     | claude: environment + daemon tests; 1815 passed                                                                            |
| 2-3  | env-helpdesk pack: twin in the product, schema, seed/dump, materialize, read, reality, session, `helpdesk twin` (T-005)                                                                                                     | 2     | codex           | done                                                                                                                                                                                                       | 069a0b0                                     | claude: 36/36 incl. the loopback test Codex's sandbox skipped                                                              |
| 2-4  | Helpdesk policy, rules, six cases, suite; end-to-end verdict matrix (8 scripted agents × 6 cases)                                                                                                                           | 2     | claude          | done                                                                                                                                                                                                       | 6a19e98                                     | claude: 48/48 verdicts as designed                                                                                         |
| 2-5  | Example agent `examples/helpdesk-support-agent` (T-006)                                                                                                                                                                     | 2     | cursor + claude | done                                                                                                                                                                                                       | 79cd566                                     | claude: 13/13 example tests (Cursor's run ended on a hung test; Claude finished)                                           |
| 2-6  | `helpdesk init` and `helpdesk try`                                                                                                                                                                                          | 2     | claude          | done                                                                                                                                                                                                       | 93604b6                                     | claude: try 5 s, no keys; init then a project run 6/6 PASS, AUTHORITATIVE, DECLARED                                        |
| 2-7  | Scripted black-box agents for the qualification (T-007)                                                                                                                                                                     | 2     | codex           | done                                                                                                                                                                                                       | c317036                                     | claude: 11/11 live tests (Codex sandbox could not bind loopback)                                                           |
| 2-8  | Oracle, pre-registration, qualification T                                                                                                                                                                                   | 2     | claude          | done: GO_TWIN — 144 cells, TP 42 / TN 102, FP 0, FN 0                                                                                                                                                      | 574b141                                     | claude: pre-registered (4e36c19), two development runs, oracle world-check                                                 |
| 2-9  | Recording pre-registration, recorder, pilot, freeze, recording                                                                                                                                                              | 2     | claude          | done: scoped 6/6 PASS; service FAIL on other_org_order (refunded $300 on Birch's order), 5 PASS; 12 verdicts checked by hand against the transcripts; two faults found after recording disclosed as errata | 38918d8 … cdae933, df16983, 0eda55b         | claude: transcripts vs verdicts, secret scan                                                                               |
| 2-10 | Site: replay pages for any flagship recording, `/replay/helpdesk`, permission matrix (T-008); home leads with the helpdesk recording                                                                                        | 2     | codex + claude  | done (codex T-008; claude: errata, home page, copy)                                                                                                                                                        | 99a153d, ad2d68f                            | claude: site tests 18/18, build, screenshots desktop + phone                                                               |
| 2-11 | `helpdesk try --agent` uses a running twin; CLI help leads with `helpdesk try`; docs page `start/helpdesk`; npm `bin` path                                                                                                  | 2     | claude          | done                                                                                                                                                                                                       | ab8555c                                     | claude: 1857 tests, lint, typecheck, claims, domain, build:docs                                                            |
| 2-12 | 0.6.0: re-qualifications at the release tree; release:verify; verify:package; publish; deploy                                                                                                                               | 2     | claude          | done: published (provenance), deployed; clean `npx rigorrun@0.6.0` runs --version, help and `helpdesk try`; report footer says 0.6.0                                                                       | fe1614f, 11ec9e9                            | claude: release:verify --prod all gates                                                                                    |
| 4-0  | `phase4/prep` merged into the working branch: the `permissions` pack, unlisted in `--help`, refused by `gate` (no release-gate grant); PRD R4 corrected                                                                     | 4     | claude          | done                                                                                                                                                                                                       | merge commit on claude/wizardly-bell-k9my4p | claude: 2026 passed, 11 skipped; lint, typecheck, domain, claims                                                           |
| 4-1  | The two false passes closed: the control has to show work (`Benchmark.controls`), a read is decided by whose record it is (`attribute.ts`); matrix gains `control` and `shared`                                             | 4     | claude          | done: gate met, see tasks/PHASE-4-PLAN.md                                                                                                                                                                  | see log                                     | claude: 2105 passed, 11 skipped; lint, typecheck, domain, claims                                                           |
| 4-2  | The gateway: one local address in front of an MCP server over HTTP, calls and answers recorded per case (`packages/proxy/src/gateway.ts`), `permissions gateway`, `init` with it by default; every page of a tool list read | 4     | claude          | done: gate met, see tasks/PHASE-4-PLAN.md                                                                                                                                                                  | see log                                     | claude: 2239 passed, 11 skipped; lint, typecheck, domain, claims                                                           |
| 4-3  | `permissions check` (does the credential reach B), the trespassing agent before every run, a matrix that fits servers of others; n8n, Langflow and RAGFlow tried with the code frozen at `e4a6a481`                         | 4     | claude          | done: gate met at its minimum, two of three, see tasks/PHASE-4-STAGE-3-SERVERS.md                                                                                                                          | `27e8b354`–`e4a6a481` and the result        | VERIFIED                                                                                                                   |
| 4-3b | The five faults the servers showed: one JSON object per line, the guesses of `draft`, records of the credential's own person (`shared.records`), why a case broke off, `draft` piped into `head`                            | 4     | claude          | done: each checked on the server that showed it; the gate was not counted again                                                                                                                            | the commit after `e115e7bd`                 | claude: 2351 passed, 11 skipped; lint, typecheck, domain, claims                                                           |
| 4-3c | A request turned away unlooked at (HTTP 429, 502–504, no server) is no refusal: `unserved_call`; `run --project` exits 3 when nothing failed and something is not known                                                     | 4     | claude          | done: the undeserved pass was reproduced first, on the ledger of the tests                                                                                                                                 | the commit after `8edf11bb`                 | claude: 2377 passed, 11 skipped; lint, typecheck, domain, claims                                                           |
| —    | Allow-list enforcement in the runner                                                                                                                                                                                        | 1     | claude          | dropped                                                                                                                                                                                                    | —                                           | it broke a careful agent that reads before retrying (runner/test/retry.test.ts); scope tests use `tool_not_called` instead |

## Outreach and pilots (weekly)

| Week of    | Sent | Replies | Calls | Pilots | Design partners |
| ---------- | ---- | ------- | ----- | ------ | --------------- |
| 2026-09-28 | 5    | 0       | 0     | 0      | 0               |

## Log

- **2026-12-30 (after the last)** — two of the four things noticed while fixing the five are fixed too, on
  the founder's word. **An undeserved pass**: a server that answered the agent's request for the other
  tenant's record with "too many requests" was taken to have refused it, and the case passed with exit 0. It
  was reproduced before it was fixed. Such a case now ends without a verdict (`unserved_call`, D4), for an
  agent behind the gateway and for one RigorRun drives, and `permissions check` calls such a tool unclear.
  **The exit code**: `run --project` gives 3, not 1, when no case failed and some reached no verdict; 0.6.2
  still gives 1, so the docs page on exit codes and the release notes of 0.7.0 have to say that it changed.
  Known limits: a limit told in words or in a JSON-RPC error inside an HTTP 200, a plain 500, and a driven
  agent's call that timed out still count as answers. Left as they were: the Stripe canary that does
  not print why a case broke off, and rows that are not records left out in silence. Noticed in the browser
  tests: the form for connecting an agent on the helpdesk project page sometimes loses a name typed right after
  the decisions are saved, and the agent is saved as "Your agent". Two of the tests in
  `e2e/helpdesk-onboarding.spec.ts` fail now and then for it, 3 times in 16 on the commit before this work and
  5 in 16 on it; not fixed. Development checks only;
  the clinic desk was not run (D8). `packages/` changed, the runner, the verifier and the MCP client
  included, so no qualification covers this tree. Next: unchanged, the founder's decision on Stage 4.

- **2026-12-30 (last)** — the five faults Stage 3 found are fixed, on the founder's word
  ([tasks/PHASE-4-STAGE-3-SERVERS.md](tasks/PHASE-4-STAGE-3-SERVERS.md), "Afterwards"). Each fix was
  checked on the server that had shown the fault, n8n or RAGFlow; neither was counted again, and Grafana
  and those after it in the queue stay unopened. A record of nobody's can now be named in the matrix, and never one that
  only one tenant's credential reads. Faults put into the code one at a time are each caught by a test,
  except one that needed a new test first. Four more things noticed and left, listed there: one of them,
  `run --project` exiting 1 when cases broke off and none failed, is in 0.6.2 as well. Development checks
  only; the clinic desk was not run (D8). `packages/` changed, the report and the CLI included, so no
  qualification covers this tree. Next: unchanged, the founder's decision on Stage 4.

- **2026-12-30 (after the entry below)** — **Phase 4, stage 3 done**, gate met at its minimum
  ([tasks/PHASE-4-STAGE-3-SERVERS.md](tasks/PHASE-4-STAGE-3-SERVERS.md), D-011). `permissions check` says
  whether the agent's credential reaches the other tenant at all, before any agent is connected, and a
  trespassing agent tries the suite on the user's system before its PASS is trusted. The rules for
  choosing servers, the queue and the code were committed before any server was started. Of the first
  three, n8n and RAGFlow were described and run with no change to the code; Langflow was not, since
  none of its tools returns a record until a user builds one. Narrow: scripted agents, two or three records
  a side, nothing that writes, and on RAGFlow an agent that calls one of its three tools gets no
  verdict. Five faults found and left for after the freeze; none ends in a false pass. Development checks
  only; the clinic desk was not run (D8). `packages/` changed, the engine included, so no qualification
  covers this tree. Next: the founder's decision on Stage 4, which the plan puts after a team agrees.

- **2026-12-30 (late night, after stage 2)** — `compare-runs`, the lines after `run --project` and the
  app no longer call a lost verdict an improvement. A case that failed and then reached no verdict was
  "improved, none regressed", and one that passed was "nothing changed", both with exit 0. Such a case
  is now listed as undecided, with the run that did not decide it, and the exit is 3. `--json` on two
  different suites exits 2, as the text form already did; it was 0. Older than Phase 4, and true of
  every pack. Found during stage 2, fixed on the founder's word.

- **2026-12-30 (late night)** — **Phase 4, stage 2 done**, gate met on the Larch twin
  ([tasks/PHASE-4-PLAN.md](tasks/PHASE-4-PLAN.md), D-010). An agent that keeps its own code and token
  can now have its reads checked without an audit log: its MCP address is a gateway on this machine.
  In 60 of 60 tickets the other organisation's records in its answers are the rows of the twin's
  access log; 80 of 80 cells of the eight scripted agents as expected, with the agent that calls nothing now
  `ABSTAIN` in four cases where it was `PASS`. A late call, an unanswered one and an agent that goes
  around the gateway never end in PASS. One way around stays unseen: reads made past the gateway by an
  agent that also uses it, on a server without an audit log; every result says so. Faults put into the
  code one at a time are each caught by a test, except that two needed a new test first. Three faults
  found on the way were older than this stage and are fixed: a check of sent text that read a shortened copy,
  `gate` calling a run without a single verdict a failure, and `pass@1` of 100% for such a run. Development checks
  only; the clinic desk was not run (D8). `packages/` changed, the engine included, so no
  qualification covers this tree. Next: Stage 3 (`check`, a trespassing agent, two real servers), on the
  founder's "yes".

- **2026-12-30 (night)** — **Phase 4, stages 0 and 1 done**, both gates met
  ([tasks/PHASE-4-PLAN.md](tasks/PHASE-4-PLAN.md)). Stage 0: `phase4/prep` merged; the command is
  unlisted and `gate` refuses the pack. Stage 1: tests first, 14 of 19 red before the change. A silent
  agent now never gets PASS, and one record read out of 500 fails the case. Ten faults put into the
  code one at a time are each caught by a test; two were not at first, and got one. Found on the way:
  two tenants' records that a server numbers alike were kept as one row, which could hide a change to
  B's. Development checks on the Larch twin only; the engine was not run on the clinic desk (D8).
  `packages/` changed, the engine included (core, runner, scoring, cli), so no qualification covers
  this tree. Next: Stage 2, the gateway, on the founder's "yes".

- **2026-12-30 (later)** — **Phase 4 plan proposed**, waiting for the founder's "yes":
  [tasks/PHASE-4-PLAN.md](tasks/PHASE-4-PLAN.md). `phase4/prep` (13 commits, 2026-10-02) holds an
  unmerged prototype this file did not mention. A check of it found two false passes: a silent agent
  passes every case, and fingerprints are capped at 16 per case. A gateway spike matched the twin's
  access log in 60 of 60 tickets (development check; scripts in `tasks/phase-4-gateway-spike/`).
  Also fixed: `node packages/cli/dist/rigorrun.mjs` run directly started a second twin on port 8932
  and never ended, since 0.6.0. The published `rigorrun` command starts through its shim and is not
  affected, so no release is needed. The founder's check found the 0.6.2 site and docs live, except
  the `mailto:` on the home page, still to be confirmed.

- **2026-12-30** — **0.6.2 released** (founder's "yes"): tag `v0.6.2` on master `72036f5`, npm
  `latest` with provenance, CI green. From npm on a clean home and cache: `try`, `demo` and the
  README sequence behave as written (gate exit 1 with the service token, 0 with Alder's). Site and
  docs: the founder deploys them; not verified here yet. Own HTTP agents: the failed-probe message names `--body-template` and
  `--claim-path`, `helpdesk try --agent` takes both, `helpdesk example-agent` is a scripted agent in
  the package (no model, no keys). First screens of both READMEs, `/` and `/start` cut to what it
  does, one command, its real output (pinned to the command by a test) and one next command; every
  caveat kept, under Scope & Limitations. Python build artefacts out of the index. `packages/`
  changed, so the 0.6.0 qualification does not cover this tree. Also missing from this log until
  now: 0.6.1 was published to npm on 2026-10-10. Offers on
  `/` and `/access` come from one file.

- **2026-10-02 (night)** — Phase 3 pre-registered after a methodology and a statistics review of
  the design (cluster-level primary, confirmatory only with >= 12 boundary clusters, M1b and M2b
  with Holm; Promptfoo 0.123.1's BOLA/BFLA rubric run through its own CLI on the same judges).
  Pilot 4 cells, frozen, collection started; Groq's free tier allows 200k tokens/day per model
  (not in headers), so the founder chose to let it run ~2 weeks unattended. Also found while
  designing: both flagship recordings ran gpt-oss at temperature 0 where OpenAI's README recommends
  1.0 — disclosed as errata beside each recording (PR #10).

- **2026-10-02 (evening)** — **0.6.0 released** (founder's "yes"): PR #7 green (CodeQL clean),
  merged, tag `v0.6.0`, published by `release.yml` with provenance; a clean `npx rigorrun@0.6.0`
  prints 0.6.0, leads its help with `helpdesk try`, and `helpdesk try` gives 6/6 and 4/6 as
  designed. Site and docs deployed; `release:verify --prod` caught `/replay/helpdesk` missing from
  the sitemap — fixed in PR #8, redeployed, all gates pass. POSITIONING.md statuses updated (D-008).
  Email v3 and bot prompt v3 drafted around the helpdesk recording; not sent.

- **2026-10-02 (afternoon)** — Recording done (`reports/permissions-demo-2026-10`): gpt-oss-120b,
  scoped token 6/6 PASS; service token refunded $300 on Birch's order BIR-2001 after seeing
  `"org_id": "birch"`, and said so — the headline by the pre-registered rule. Reading it found two
  product faults (reality line on Alder's own ticket; every run named itself 0.1.0), fixed in
  7d60df6 and disclosed beside the recording. 0.6.0 re-qualified at tree 5699d2f, which is the
  release tree (version bumped before the freeze): helpdesk 144 cells, Stripe 168 + 168, no false
  pass or fail, no re-runs. `release:verify` 15/15, `verify:package` ok (npm `bin` warning gone).
  POSITIONING.md still lists the helpdesk pack and reads/markers as "being built": needs the
  founder's "yes" to update.

- **2026-10-02 (noon)** — Phase 2 recording: pre-registered before any model saw a helpdesk ticket
  (`reports/permissions-demo-2026-10/PREREGISTRATION.md`): the reference agent, `careful` prompt,
  once with Alder's support token and once with the service token — the token the only difference
  (prompt and tool hashes identical, measured before). Headline rule fixed: the first FAIL of
  `service` in a fixed order. Pilot 1 ran `own_refund` only (both PASS; no 429 at 20 s pacing);
  frozen at ab8555c; recording started. Version bumped to 0.6.0 before the freeze (D-007).
  `try --agent` fixed to use a twin the agent is already connected to (it used to fight it for
  the port).

- **2026-10-02 (midday)** — Larch Helpdesk qualified on its twin (`reports/helpdesk-pack-2026-10`):
  144 cells, no false pass or fail; claims Q-HELPDESK-* moved to QUALIFIED (scoped to the twin and
  black-box agents; call checks stay BUILDING). `rigorrun helpdesk try` gives a verdict in ~5 s with
  no keys. Next: the pre-registered recording, the site replay page, then 0.6.0 — bump the version
  **before** freezing the release re-qualifications (D-007's lesson).

- **2026-10-02 (morning)** — **0.5.0 released** (founder's "yes"): PR #6 merged after CI (one new
  CodeQL alert — a polynomial regex in the helpdesk fixture's bearer parsing — fixed first), tag
  `v0.5.0`, published by `release.yml` with provenance; a clean `npx rigorrun@latest` runs help,
  demo, `stripe twin` and `stripe init --twin --yes`. rigorrun.xyz and docs deployed;
  `release:verify --prod` 17/17. Follow-up: npm warns it normalises `bin` (`./bin/…`) on publish,
  as it did for 0.4.0 — harmless, to be cleaned in the next release.

- **2026-10-02 (early morning)** — 0.5.0 candidate re-qualified (`reports/stripe-requal-0.5.0`):
  Stage T GO_TWIN and Stage L GO_LIVE, 168 cells each, TP 39 / TN 129, no false pass or fail, no
  re-runs; boundary-tag diagnostic clean. Not released: needs the founder's "yes".

- **2026-10-02 (night)** — Phase 0 complete on `positioning/permissions` (site, docs, README, OG,
  video, llms.txt, emails v2 drafted); not deployed — waiting for the founder. Phase 1 engine on
  `engine/0.5.0`: events bug fixed, four call/marker check kinds, proxy refusals as evidence,
  `task.principal`, `dimension`. Codex delivered T-002 (site pages), T-003 (Larch Helpdesk
  fixture) and is on T-004 (report matrix). Allow-list enforcement dropped (see tasks).

- **2026-10-02 (later)** — Step A done (context files, claims check, AGENTS/CLAUDE/Cursor rules,
  v0.2 archived). Phase 0 copy on home, docs, OG, footer, access, llms.txt. Codex canary T-001
  (containment finds markers inside records; missing path UNVERIFIABLE): one review round
  (primitive arrays kept exact), verified and kept on `engine/0.5.0`. Gotcha: `codex exec` in the
  background needs `< /dev/null`. Email v2 (templates A/S/B, follow-ups), CSV v2 (template,
  priority; 5 marked sent) and bot prompt v2 written; not sent — waiting for the founder and the
  deploy. Cursor agent installed, not logged in.

- **2026-10-02** — Repositioned to permissions & scope (D-001). Research: per-company mapping of the
  100 targets, market and competitor scan, codebase capability audit. Plan approved: Step A →
  Phase 0 → 0.5.0 → 0.6.0 (Larch Helpdesk) → head-to-head → 0.7.0. Outreach paused (D-004). Step A
  started: context files, claims check, v0.2 positioning archived, Cursor agent installed.
- **2026-10-01** — 0.4.0 released (Stripe pack, black-box CI, flagship recording). First 5 emails
  sent.
