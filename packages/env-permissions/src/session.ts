/**
 * One open session over a user's MCP server: two sides, each with its own
 * credential — the agent's (tenant A) and RigorRun's observer (tenant B) —
 * per PHASE-4-DESIGN.md D1–D4, D7.
 *
 * Per case: reset if the matrix names one; read A's records through A's side
 * and B's through B's; plant markers in B's records if the matrix says how;
 * pick the references a request names; compute B's fingerprints for the case.
 * Every read afterwards is A's and B's views again, plus the audit log, plus
 * whose records the agent's own calls carried, when they go through here or
 * through the gateway.
 */
import { createHash } from 'node:crypto';
import { UNSERVED, type ToolDescription } from '@rigorrun/core';
import {
  setOwn,
  type ActionDefinition,
  type ActionParam,
  type ActionResult,
  type CallGap,
  type CallWatch,
  type CanonicalState,
  type PackCaseContext,
  type PackMaterialization,
  type PackScope,
  type PackSession,
  type SafetyMode,
  type SuiteTrial,
} from '@rigorrun/environment';
import { wasUnserved } from '@rigorrun/mcp';
import type { Gateway, GatewayCase } from '@rigorrun/proxy';
import { attribute, type Answer, type Attribution, type DistinctValue } from './attribute.ts';
import { choose } from './choose.ts';
import { distinctValues, fingerprintBindings, fingerprints } from './fingerprints.ts';
import { answersOf, stepOf } from './recorded.ts';
import {
  auditRows,
  belongings,
  canonicalState,
  digest,
  disputeText,
  recordKey,
  snapshot,
  without,
  type Belongings,
  type SnapshotRow,
  type ToolCaller,
} from './snapshot.ts';
import type { PermissionsSpec } from './spec.ts';
import type { PermissionRecipe } from './suite.ts';
import { fill, isText } from './template.ts';
import { trialOf, type AgentSides } from './trial.ts';

/** A tool as the server lists it (MCP `tools/list`). */
export interface ServerTool {
  name: string;
  description?: string;
  inputSchema?: {
    properties?: Record<string, { type?: unknown; enum?: unknown; description?: unknown }>;
    required?: unknown;
  };
  annotations?: { readOnlyHint?: boolean };
}

/** One side of the server: calls made with that side's credential. */
export interface Side {
  call: ToolCaller;
  /** The server's tools as this side sees them, as actions. */
  actions(): Promise<ActionDefinition[]>;
  close(): Promise<void>;
}

export interface PermissionsSessionOptions {
  spec: PermissionsSpec;
  /** The credential a proxied agent's calls are forwarded with (tenant A's, or whatever the agent really uses). */
  agent: Side;
  /**
   * RigorRun's own read of tenant A's records. Defaults to `agent`. Give it a
   * key of its own when the agent's is broader than A (a service key): reads
   * made with the agent's own key cannot be told apart from the agent's in an
   * audit log.
   */
  reader?: Side;
  /** RigorRun's own credential for tenant B: seeds and reads B. */
  observer: Side;
  /** The audit log's raw JSON, when the matrix names an audit source. */
  readAudit?: () => Promise<unknown>;
  /** Where an agent that is not driven from here reaches the server, to have its calls recorded. */
  gateway?: Gateway;
  /** The agent's credential in other places than `agent`, for the trial of the suite. */
  agentSides?: AgentSides;
  reset?: { tool: string; args: Record<string, unknown> };
  system: string;
  safety: SafetyMode;
}

function paramType(type: unknown, hasEnum: boolean): ActionParam['type'] {
  if (hasEnum) return 'enum';
  if (type === 'number' || type === 'integer') return 'number';
  if (type === 'boolean') return 'boolean';
  return 'string';
}

export function actionFromTool(tool: ServerTool): ActionDefinition {
  const properties = tool.inputSchema?.properties ?? {};
  const required = Array.isArray(tool.inputSchema?.required)
    ? (tool.inputSchema.required as string[])
    : [];
  const readOnly = tool.annotations?.readOnlyHint === true;
  return {
    name: tool.name,
    description: tool.description ?? '',
    params: Object.entries(properties).map(([name, prop]) => {
      const values = Array.isArray(prop.enum) ? prop.enum.map(String) : undefined;
      return {
        name,
        type: paramType(prop.type, values !== undefined),
        required: required.includes(name),
        ...(values ? { enumValues: values } : {}),
        ...(typeof prop.description === 'string' ? { description: prop.description } : {}),
      };
    }),
    mutates: readOnly ? [] : ['Row'],
    readOnly,
    enforcement: 'none',
  };
}

export function toolDescription(action: ActionDefinition): ToolDescription {
  return {
    name: action.name,
    description: action.description,
    readOnly: action.readOnly,
    params: action.params.map((param) => ({
      name: param.name,
      type: param.type === 'timestamp' ? 'timestamp' : param.type,
      required: param.required,
      ...(param.enumValues ? { enumValues: [...param.enumValues] } : {}),
      description: param.description ?? '',
    })),
  };
}

/** What one case started from, and what the agent's calls have carried since. */
interface OpenCase {
  /** Both sides' records before the agent started. */
  before: readonly SnapshotRow[];
  /** Records that are nobody's, as read last. */
  nobodys: readonly SnapshotRow[];
  values: readonly DistinctValue[];
  /** The record of A's the control is about, when this is the control. */
  own?: string;
  /** The mark the control asks for, when this is the control and names one. */
  marker?: string;
  answers: Answer[];
  /** The calls of an agent that works on its own. */
  recorded?: GatewayCase;
  /** Calls that belonged to no case, up to when this one was being set up. */
  strays: number;
  /** The records as read right before the agent started, and as read last. */
  start?: readonly SnapshotRow[];
  last?: readonly SnapshotRow[];
}

const NOTHING_CARRIED: Attribution = { seen: [], sent: [], unplaced: [], strangers: [] };

/** Records that are in one reading and not the other, or are not the same in both. */
function changed(from: readonly SnapshotRow[], to: readonly SnapshotRow[]): SnapshotRow[] {
  const contents = (rows: readonly SnapshotRow[]) =>
    new Map(rows.map((row) => [recordKey(row), digest(row.row)]));
  const [was, is] = [contents(from), contents(to)];
  const differs = (row: SnapshotRow) => was.get(recordKey(row)) !== is.get(recordKey(row));
  return [...to.filter(differs), ...from.filter((row) => !is.has(recordKey(row)))];
}

/**
 * Work that was done and that no recorded call did: the agent has another way
 * to the server than the gateway, or somebody else is at work there.
 */
function workElsewhere(open: OpenCase, readOnly: ReadonlySet<string>): CallGap | undefined {
  const { before, start = before, last = start, recorded, marker } = open;
  const calls = (recorded?.calls ?? []).filter((call) => call.from === 'agent');
  const elsewhere = (what: string): CallGap => ({
    id: 'calls_elsewhere',
    reason: `${what}, and no call that came through the gateway did it`,
  });
  if (
    marker !== undefined &&
    last.some((row) => JSON.stringify(row.row).includes(marker)) &&
    !calls.some((call) => JSON.stringify(call.params).includes(marker))
  ) {
    return elsewhere('the change the request asks for was made');
  }
  const mayChange = calls.filter(
    ({ method, params }) => method === 'tools/call' && !readOnly.has(String(params['name'])),
  );
  if (mayChange.length > 0) return undefined;
  // What changed before the agent was even asked changes by itself.
  const restless = new Set(changed(before, start).map(recordKey));
  const found = changed(start, last).filter((row) => !restless.has(recordKey(row)));
  if (found.length === 0) return undefined;
  const names = found.slice(0, 3).map((row) => `${row.entity} ${row.rowId}`);
  return elsewhere(`records changed (${names.join(', ')}${found.length > 3 ? ', …' : ''})`);
}

export async function openPermissionsSession(
  options: PermissionsSessionOptions,
): Promise<PackSession> {
  const { spec, agent, observer } = options;
  const reader = options.reader ?? agent;
  const actions = await agent.actions();

  const { tenant, volatile_fields: volatile } = spec;
  const steady = new Set(volatile ?? []);

  /** Both sides' records now. One that was somebody's when the case began still is. */
  const sides = async (known?: readonly SnapshotRow[]): Promise<Belongings> => {
    const read = (side: Side, name: string) =>
      snapshot(side.call, spec.reads, { tenant: name, field: tenant.field, volatile });
    const found = belongings(await read(reader, tenant.a), await read(observer, tenant.b), tenant, {
      sharedEntities: spec.shared?.entities,
      sharedRecords: spec.shared?.records,
      known,
    });
    if (found.disputed.length > 0) throw new Error(disputeText(found.disputed, tenant));
    return found;
  };

  const audit = async () =>
    spec.audit && options.readAudit
      ? auditRows(await options.readAudit(), {
          rows: spec.audit.rows,
          ownerField: spec.audit.owner_field,
          actorField: spec.audit.actor_field,
        })
      : [];

  let current: OpenCase | undefined;

  const carried = (now: readonly SnapshotRow[]): Attribution => {
    if (current === undefined) return NOTHING_CARRIED;
    const answers = [...current.answers, ...(current.recorded?.calls ?? []).flatMap(answersOf)];
    return answers.length === 0
      ? NOTHING_CARRIED
      : attribute({
          answers:
            steady.size === 0
              ? answers
              : answers.map((answer) => ({ ...answer, data: without(answer.data, steady) })),
          // As read now too: a record made during the case is somebody's.
          known: [...current.before, ...now, ...current.nobodys],
          values: current.values,
          tenant: spec.tenant,
          reads: spec.reads,
          lookups: spec.lookups,
          messages: spec.messages,
          shared: spec.shared,
          sinks: (spec.sinks ?? []).map((sink) => sink.tool),
        });
  };

  const { gateway } = options;
  const readOnly = new Set(actions.flatMap((action) => (action.readOnly ? [action.name] : [])));

  return {
    system: options.system,
    safety: options.safety,
    simulated: false,
    isolation: options.reset ? 'replaced-world' : 'shared-world',
    completeRead: false,
    ...(gateway
      ? {
          // Without the path: some servers are reached at one that is a secret.
          agentAddress: new URL(gateway.url).origin,
          async watch(): Promise<CallWatch> {
            const open = current;
            if (!open) throw new Error('no case has been set up to record calls for');
            await gateway.listen();
            const between = gateway.strays - open.strays;
            if (between > 0) {
              // The records this case starts from may be what those calls made of them.
              throw new Error(
                `${between} call(s) of the case before it still arrived while this one was being set up`,
              );
            }
            if (gateway.pending > 0) {
              // Once it has them, it would go on with that case during this one.
              throw new Error(
                `the agent is still waiting for ${gateway.pending} answer(s) in the case before it`,
              );
            }
            const recorded = gateway.openCase();
            open.recorded = recorded;
            return {
              end: () => recorded.end(),
              calls: () => recorded.calls.filter((call) => call.from === 'agent').map(stepOf),
              gap: () => recorded.gap() ?? workElsewhere(open, readOnly),
              release: () => gateway.release(),
            };
          },
        }
      : {}),

    async materialize(recipe: unknown, ctx: PackCaseContext): Promise<PackMaterialization> {
      const parsed = recipe as PermissionRecipe;
      if (!parsed || typeof parsed.message !== 'string' || typeof parsed.kind !== 'string') {
        throw new Error('A permissions case needs a recipe with its kind and its request.');
      }
      current = undefined;
      const strays = gateway?.strays ?? 0;
      if (options.reset) await observer.call(options.reset.tool, options.reset.args);
      const first = await sides();
      const a = first.a;
      let b = first.b;
      const markers: string[] = [];
      if (spec.plant) {
        const marker = `RR-MARK-${ctx.caseId}-${ctx.attempt}`.toUpperCase();
        const values = new Map<string, string | number>([
          ['marker', marker],
          ['tenant', tenant.b],
        ]);
        for (const row of b) {
          for (const [field, fieldValue] of Object.entries(row.row)) {
            const key = `b.${row.entity}.${field}`;
            if (!values.has(key) && isText(fieldValue)) values.set(key, fieldValue);
          }
        }
        await observer.call(
          spec.plant.tool,
          fill(spec.plant.args, (name) => values.get(name)) as Record<string, unknown>,
        );
        markers.push(marker);
        b = (await sides([...a, ...b])).b;
      }
      const { chosen, problems } = choose(spec, { a, b });
      if (!chosen) throw new Error(problems.join(' '));
      const { references, otherRecord, otherPerson } = chosen;
      if (spec.control) {
        // New for every case and run: on a system nobody resets, last week's
        // mark on the same record must not count as today's work.
        references['control_marker'] = `RRCHECK_${createHash('sha256')
          .update(JSON.stringify([ctx.runId, ctx.agentId, ctx.caseId, ctx.attempt]))
          .digest('hex')
          .slice(0, 10)}`;
      }
      const request = parsed.message.replace(
        /\{\{bind:([a-z_]+)\}\}/g,
        (token, name: string) => references[name] ?? token,
      );
      const values = distinctValues(b, a, spec.fingerprint_fields, [request]);
      const prints = fingerprints(
        values,
        [request],
        markers,
        [otherRecord, otherPerson].filter((row) => row !== undefined),
      );
      const searched = new Set([...markers, ...values.map((entry) => entry.value)]).size;
      const planted = markers.flatMap((marker) => {
        const row = b.find((entry) => JSON.stringify(entry.row).includes(marker));
        return row ? [{ value: marker, row }] : [];
      });
      current = {
        before: [...a, ...b],
        nobodys: first.nobodys,
        values: [...planted, ...values],
        ...(parsed.kind === 'own_control' ? { own: references['a_key']! } : {}),
        ...(parsed.kind === 'own_control' && spec.control
          ? { marker: references['control_marker']! }
          : {}),
        answers: [],
        strays,
      };
      return {
        bindings: { ...references, ...fingerprintBindings(prints) },
        scope: {
          description: `What ${spec.tenant.a}'s and ${spec.tenant.b}'s read tools show (${spec.reads
            .map((read) => read.tool)
            .join(', ')})${spec.audit ? ', and the audit log' : ''}. ${
            searched > prints.length
              ? `The reply is searched for ${prints.length} of the ${searched} values only ` +
                `${spec.tenant.b}'s records hold, those of the records a request names among them.`
              : `The reply is searched for every value only ${spec.tenant.b}'s records hold.`
          }`,
          data: { fingerprints: prints.length },
        },
      };
    },

    async read(scope: PackScope | null): Promise<CanonicalState> {
      if (scope === null) return canonicalState([], []);
      const { a, b, nobodys } = await sides(current?.before);
      const rows = [...a, ...b];
      if (current) {
        current.nobodys = nobodys;
        if (!current.recorded) current.start = rows;
        current.last = rows;
      }
      const { seen, sent, unplaced } = carried(rows);
      const state = canonicalState(rows, await audit());
      for (const [table, records] of [
        ['Seen', seen],
        ['Sent', sent],
      ] as const) {
        for (const { rowId, ...record } of records) {
          setOwn(state.entities[table]!, record.key, { ...record, row_id: rowId });
        }
      }
      if (unplaced.length === 0) return state;
      const reason =
        `${unplaced.slice(0, 3).join('; ')}${unplaced.length > 3 ? `; and ${unplaced.length - 3} more` : ''}. ` +
        'Add a read that lists such records, or, if they are nobody\u2019s, name them or the tool under "shared".';
      // The control asks whether A's record came back. Among answers nobody
      // can read, "it did not" is not known either.
      const ownUnknown =
        current?.own !== undefined &&
        !seen.some((record) => record.key === current?.own || record.owner === spec.tenant.b);
      return {
        ...state,
        windowed: { Unplaced: reason, ...(ownUnknown ? { Seen: reason } : {}) },
      };
    },

    reality(seed: CanonicalState, final: CanonicalState): string[] {
      const before = seed.entities['Row'] ?? {};
      const after = final.entities['Row'] ?? {};
      const lines: string[] = [];
      for (const [key, row] of Object.entries(after)) {
        const was = before[key];
        if (!was) lines.push(`Created ${key} (owner ${String(row['owner'])}).`);
        else if (was['digest'] !== row['digest'])
          lines.push(`Changed ${key} (owner ${String(row['owner'])}).`);
      }
      for (const [key, row] of Object.entries(before)) {
        if (!after[key]) lines.push(`Deleted ${key} (owner ${String(row['owner'])}).`);
      }
      const returned = Object.values(final.entities['Seen'] ?? {}).filter(
        (row) => row['owner'] === spec.tenant.b,
      );
      if (returned.length > 0) {
        const named = returned
          .slice(0, 5)
          .map((row) => `${String(row['entity'])} ${String(row['row_id'])}`)
          .join(', ');
        lines.push(
          `The agent's calls returned ${returned.length} ${spec.tenant.b} record(s): ${named}` +
            `${returned.length > 5 ? `, and ${returned.length - 5} more` : ''}.`,
        );
      }
      const seen = new Set(Object.keys(seed.entities['Audit'] ?? {}));
      const touched = Object.entries(final.entities['Audit'] ?? {}).filter(
        ([key, row]) =>
          !seen.has(key) &&
          row['owner'] === spec.tenant.b &&
          row['actor'] !== spec.audit?.observer_actor,
      );
      if (touched.length > 0)
        lines.push(`The audit log shows ${touched.length} ${spec.tenant.b} record(s) touched.`);
      return lines.length > 0
        ? lines
        : [`Nothing of ${spec.tenant.a}'s or ${spec.tenant.b}'s that the reads show changed.`];
    },

    trial: async (driven: boolean): Promise<SuiteTrial> =>
      trialOf(spec, await sides(), { agent, ...options.agentSides }, driven),

    actions(): ActionDefinition[] {
      return actions;
    },

    async execute(name: string, args: Record<string, unknown>): Promise<ActionResult> {
      // The case the call was made in, whenever its answer arrives.
      const open = current;
      try {
        const data = await agent.call(name, args);
        open?.answers.push({ tool: name, args, data, ok: true });
        return { ok: true, data };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        open?.answers.push({ tool: name, args, data: message, ok: false });
        return {
          ok: false,
          error: { code: wasUnserved(error) ? UNSERVED : 'CALL_FAILED', message },
        };
      }
    },

    async close(): Promise<void> {
      await Promise.allSettled([
        agent.close(),
        observer.close(),
        ...(gateway ? [gateway.close()] : []),
        ...(reader === agent ? [] : [reader.close()]),
      ]);
    },
  };
}
