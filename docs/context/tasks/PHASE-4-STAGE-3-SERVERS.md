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
