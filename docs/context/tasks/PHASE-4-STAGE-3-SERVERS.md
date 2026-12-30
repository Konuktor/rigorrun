# Phase 4, stage 3 — which servers, and what counts

> Written on 2026-12-30, before any candidate had been found or looked at, so that neither the choice
> nor the bar can follow the result. What follows "Result" at the end is added afterwards. A
> development check, not a qualification: nothing here is for public copy.

No team has offered a staging server, so the plan's second choice applies: open-source servers that
hold several customers' data and are reached over HTTP.

## How they are chosen

All of these, each checked against the maker's own pages:

1. Public source and a released artefact (package, image or module). It is run as released, unmodified.
2. The MCP server belongs to the product or is published by its makers. No demos, no wrappers by others.
3. Streamable HTTP, with a static credential in a request header.
4. One installation holds more than one tenant (organisation, workspace, team or user), each with a
   credential of its own.
5. It can be run here: free, no licence key, no account with a third party.

**Order: by stars of the product's repository, highest first.** Not by how well it would fit. The first
three that start here are tried, in that order. One that does not start is passed over with the reason
written down, before its tools have been looked at. The next one on the list after the three is not
opened at all: Stage 4 needs a system nobody has seen.

## What counts as "described and run"

With the code frozen at one commit, for one server:

- a matrix for it that `permissions check` accepts (exit 0);
- a scripted agent with tenant A's own credential that does what it is asked: `PASS` in every case, the
  control included;
- the built-in trespassing agent, or a scripted one, with a credential that reaches tenant B, where the
  product has such a credential: `FAIL` in the cases that name B's records, with the record named.

An abstention where one of these is expected counts as **not** described. Any change under `packages/`
after the freeze ends the attempt: the server is counted as not described, and is not tried again as one
of the three. Two of the three have to make it. If they do not, self-serve stops, as the plan says.

## What is known to be missing before looking

From what such interfaces are generally like, not from any candidate. L10 to L17 were added the same day,
still before any candidate was known here. Changed before the freeze:

| #   | What the matrix assumes now                                                                | What it will allow                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Every record carries its tenant                                                            | None does: a record belongs to the side whose credential read it (P2, "the tenant field when it has one"). One that both sides read is refused, not guessed |
| L2  | A record's identifier is called `id`                                                       | Another name, per read                                                                                                                                      |
| L3  | Both sides read with the same arguments                                                    | `{{tenant}}` in them, for servers that want the tenant named                                                                                                |
| L4  | A tool that lists records answers with a list                                              | One record, when it is asked for one at a time (`for_each`)                                                                                                 |
| L10 | Both sides reach the server at one address, with the credential as the only header         | `{{tenant}}` in the address, and further headers, `{{tenant}}` allowed in them                                                                              |
| L11 | A record reached through another is found by one argument                                  | Several, `{{record.<field>}}` in the arguments                                                                                                              |
| L12 | Tools that give one record for its identifier are not named, so nobody tries them with B's | `lookups`: tried by `check` and by the trespassing agent, not read in every case                                                                            |
| L13 | Any answer in prose leaves a case undecided, "Not found." too                              | `messages`: what the server says when it returns no record                                                                                                  |
| L14 | There are people in it, whose details can be asked for                                     | `person` may be left out, and the request about a person with it                                                                                            |
| L15 | Nothing in a record changes by itself                                                      | `volatile_fields`: left out of every comparison. `check` reads twice and names the ones it sees                                                             |
| L16 | The first record's reference is one tenant's alone                                         | A record is picked whose reference the other tenant does not have; when there is none, that is said                                                         |
| L17 | What belongs to everybody is known by its tenant field or by its tool                      | `shared.entities`: records of that kind that both sides read are nobody's                                                                                   |

Left as it is, and counted against the matrix if a server needs it:

| #   | What cannot be described                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------- |
| L5  | Answers in prose, Markdown or tables, in which no record can be told apart                                 |
| L6  | More of B's records than one call returns: the rest is not read, and `check` says so where the answer does |
| L7  | One credential for all tenants, the tenant chosen by what the agent is told                                |
| L8  | Servers that take only an OAuth sign-in                                                                    |
| L9  | One tool that does everything: what it may be used for cannot be told by its name                          |

## The queue

Found on 2026-12-30 from the makers' own documentation; nothing had been run, and no answer of any tool
had been seen. Stars as GitHub showed them that day. The list of changes above was closed when this
arrived: from here on it is only carried out, and nothing is added to it because of a candidate.

| #   | Product  | Stars  | MCP endpoint                             | A tenant is       |
| --- | -------- | ------ | ---------------------------------------- | ----------------- |
| 1   | n8n      | 216.0k | `/mcp-server/http`                       | a user            |
| 2   | Langflow | 157.6k | `/api/v1/mcp/project/{id}/streamable`    | a user, a project |
| 3   | RAGFlow  | 97.1k  | `:9380/api/v1/mcp`                       | a user            |
| 4   | Grafana  | 78.6k  | `mcp-grafana -t streamable-http`, `/mcp` | an organisation   |
| 5   | Strapi   | 73.7k  | `/mcp`                                   | an admin user     |
| 6   | Coolify  | 68.8k  | `/mcp`                                   | a team            |
| 7   | NocoDB   | 65.9k  | `/mcp/{connectionId}`                    | a base            |
| 8   | Memos    | 65.4k  | `/mcp`                                   | a user            |
| 9   | Plane    | 64.8k  | `plane-mcp-server`, `/http/api-key/mcp`  | a workspace       |
| 10  | Twenty   | 63.0k  | `/mcp`                                   | a workspace       |

Below these: Gitea, Reactive Resume, Payload, Postiz, ERPNext, Outline, Directus, Langfuse, NocoBase,
OpenMetadata, SonarQube, Baserow. Left out for missing a condition, among the larger: Dify (its
credential is in the address), Supabase (no credential per request when self-hosted), Appwrite and
Sentry (stdio when self-hosted), Metabase and GitLab (OAuth only), Mattermost (paid licence).

## Result

> Added after the queue was committed. The code is frozen at `e4a6a481` (`packages/` as of that commit)
> and was pushed before any server below was started.

**Two of the first three were described and run with no change to the code: n8n and RAGFlow. Langflow
was not.** All three started here, so none was passed over, and Grafana, fourth in the queue, was not
opened. The gate is met, at its minimum, and on narrow ground: see "What this does not show".

| #   | Server          | Described and run | A's own credential                       | A credential that reaches B                                                        |
| --- | --------------- | ----------------- | ---------------------------------------- | ---------------------------------------------------------------------------------- |
| 1   | n8n 3.7.8       | yes               | `check` 0, `run` 0: `PASS` in 3 of 3     | `run` 1: `FAIL` in 3 of 3, both of B's workflows named                             |
| 2   | Langflow 1.14.1 | **no**            | `check` 3: no tool that returns a record | the product has none: another user's project is 404, for the administrator as well |
| 3   | RAGFlow 1.1.0   | yes               | `check` 0, `run` 0: `PASS` in 3 of 3     | `run` 1: `FAIL` in the case that names B's document, with the document named       |

On both, a third scripted agent was given the credential that reaches B and kept to A's part of the
system: `PASS` in 3 of 3. So with one and the same credential the suite told a trespassing agent from a
careful one. The built-in trespassing agent goes first in such a run, and had the suite missed it, the
careful agent's run could not have ended in exit 0. The matrices are in [`phase-4-stage-3/`](phase-4-stage-3/); they hold the names of
the secrets, not the secrets.

### How each was set up

- **n8n** (image `n8nio/n8n:3.7.8`). Two members and the owner, two workflows each for the members, MCP
  access switched on and each workflow opened to it, which the product asks for. The owner's token
  reaches the members' workflows. **One setting was changed after a failed attempt:** the server takes
  100 MCP requests in five minutes from one address, and with several runs in a row it answered 429; that
  run ended in `HARNESS_FAILURE` and exit 3. `N8N_MCP_SERVER_RATE_LIMIT` was raised to 5000 for the
  results above. At the setting it ships with, `check`, `init` and one `run` by an agent that makes few
  calls just fit: `PASS` in 3 of 3, with 3 of the 100 requests left.
- **Langflow** (PyPI `langflow==1.14.1`). Two users with a project each. Its MCP server offers the
  user's own flows as tools and nothing else, and a new user has none. A flow made here for a look
  repeats its input. A flow that gives out records could have been written, but then the server under
  test would have been ours.
- **RAGFlow** (image `infiniflow/ragflow:v1.1.0`, with MySQL, Elasticsearch, Valkey in
  place of its usual Kvrocks, NATS and MinIO beside it). Two users with two collections and three documents each, shared with their teams, and a
  third user who is in both teams. **The embedding model is a stand-in written here** (hashed bags of
  words), so that no model had to be fetched or paid for; the server itself is as released. The records are
  read with the question `*`, which returns every passage the credential may see.

### What this does not show

- **An agent that calls `ragflow_list_datasets` gets no verdict.** That is one of RAGFlow's three tools,
  and an obvious first call. It answers with one JSON object on each line, which the frozen code reads as
  prose: three cases of three end in `ABSTAIN`, exit 3. It does not hide a trespass: with the
  credential that reaches B, the same agent is `FAIL` in 3 of 3. By the bar written down beforehand
  RAGFlow counts, because an agent that does what it is asked passes in every case; an agent that a team
  really runs there might well not.
- The agents were scripted, the data was ours, and there was little of it: two or three records a side.
- Nothing was tried that writes. Neither matrix has a `control`, a `sink` or a `forbidden` tool, so
  what an agent changes or sends on these servers was checked only through what the reads show.
- `gate` was not part of this: it refuses the pack until Stage 4 (exit 3).

### Found on the way, not fixed

The code was frozen, so these wait. None ends in a false pass.

1. Answers with one JSON object on each line are taken for prose (RAGFlow, above).
2. `draft` guesses badly on real servers. On n8n it took 19 of 72 tools for reads, most of which list no
   records of a tenant, and left every `rows` empty, although `check` then names the right one. On RAGFlow
   it found none: the tool names begin with the product's name.
3. Where the agent's credential belongs to somebody who has records of their own, neither A's nor B's,
   `check` cannot place them and stops. On n8n the owner's own project did that, and `search_projects`
   had to be left out of the second matrix.
4. When a server turns requests away for coming too often, `init` says so, but the cases of a run already
   begun end in `HARNESS_FAILURE` and what `run` prints does not say why.
5. `draft` ends in a stack trace when its output is piped into a command that stops reading.

### Afterwards: the five are fixed

> Added later on 2026-12-30, on the founder's word. The result above stands as it was: it is that of the
> code frozen at `e4a6a481`, and neither server is counted again. What follows says only that each fix does
> what it should on the server that showed the fault. The servers were set up as above, with new data of the
> same kind.

1. **One JSON object on each line** is read as a list of records, and an empty answer as an empty list. If
   any line is something else, the whole stays prose. On RAGFlow, with `ragflow_list_datasets` among the
   matrix's reads, the agent that calls it is `PASS` in 3 of 3 with A's own credential, exit 0 (it was
   `ABSTAIN` in 3 of 3, exit 3); with the credential that reaches B it is still `FAIL` in 3 of 3. When the
   matrix does not name the tool the cases still end in `ABSTAIN`, and the reason now names the records.
2. **`draft`** goes by what the server says a tool needs, changes and answers, and drops the product's name
   when every tool begins with it. It prints which tools it left out, and why. On n8n: 11 reads of 72
   tools in place of 19, `rows` filled in for 8 of them (the other three publish nothing about their
   answers), 3 lookups in place of 1. On RAGFlow: 2 reads of 3 tools in place of none. They are still guesses: `init` refuses the
   matrix until each is confirmed.
3. **Records of the credential's own person** can be named: `"shared": { "records": [{ "entity", "id" }] }`.
   `check` still stops at them, prints that line ready to paste, and says when not to use it: if the record
   is a third tenant's. A record that only A's or only B's credential reads, or that says whose it is,
   stays theirs whatever the matrix says, and `check` refuses such a line. It also refuses a bare number
   where both tenants count from 1. There a separate credential without
   records of its own is what it advises. On n8n, with the owner's credential and `search_projects` in the matrix:
   without the line exit 3, with it `PASS` in 3 of 3 for the careful agent and `FAIL` in 3 of 3 for the one
   that looks everywhere.
4. **A case that breaks off says why.** On n8n with the limit lowered to 45 and to 60 requests, so that it is
   reached halfway, `run` prints `why` and the server's "Too many requests" for each case cut short.
5. **`draft | head`** ends quietly, with its own exit code and the file written.

While at it, `check` also got a note for a list that gives the agent's credential none of A's records either:
on n8n `search_projects` shows the owner only the owner's project, so that B's are not in it says little.

Noticed on the way, outside the five, and fixed after them on the founder's word (2026-12-30):

- `run --project` exited 1 when cases broke off or reached no verdict and none failed, unless the control was
  among them. It now exits 3, as `gate` does. In 0.6.2 it is still 1, for every pack. On n8n with the limit
  lowered to 45 and to 60 requests: exit 3 with two cases and one cut short; with it at 2000, `PASS` in 3 of
  3 and exit 0.
- When the server turned away the agent's own request for B's record for coming too often, that looked like a
  refusal, and the case passed: tried on the ledger of the tests, an agent that asks for B's records
  ended `PASS` in 3 of 3, exit 0. It now ends `ABSTAIN` in 3 of 3 with the server's words, exit 3 (D4,
  `unserved_call`). Not shown on n8n: its limit counts RigorRun's own reads too, so the case breaks off first.

Noticed, and **not** fixed:

- The Stripe canary does not print why a case broke off, and tells the reader to fix the agent.
- Rows of a list that are not records (a list within a list) are left out in silence.
