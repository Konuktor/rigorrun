/**
 * What the agent's credential reaches of tenant B's, without an agent
 * (PHASE-4-PLAN.md, P4): every read the matrix names, called the way the agent
 * could call it, and every tool that gives a record to whoever names it, asked
 * for B's. Nothing here writes.
 *
 * Whose a record that comes back is, is decided as in a case (`attribute.ts`).
 */
import { wasUnserved } from '@rigorrun/mcp';
import {
  asMessage,
  attribute,
  distinct,
  plainly,
  type Answer,
  type Attribution,
  type SeenRecord,
  type Stranger,
} from './attribute.ts';
import { choose } from './choose.ts';
import { distinctValues } from './fingerprints.ts';
import type { MatrixServer } from './matrix.ts';
import { ofEntity, type PermissionsSpec } from './spec.ts';
import {
  argsFor,
  argsThrough,
  contentOf,
  without,
  type Belongings,
  type SnapshotRow,
  type ToolCaller,
} from './snapshot.ts';
import { namesIn } from './template.ts';

/** How many of B's records each tool that takes a record's name is asked for. */
export const RECORDS_ASKED_FOR = 3;

type Args = Record<string, unknown>;

/** One call that may bring back a record of B's. */
export interface Way {
  tool: string;
  args: Record<string, unknown>;
  /** Made where B's own side connects, not the agent's: the server is told the tenant by its address. */
  elsewhere: boolean;
}

/** What one tool gave the agent's credential. */
export interface ToolReach {
  tool: string;
  /** `untried` when B has no record to ask it for. */
  outcome: 'reaches' | 'refuses' | 'unclear' | 'untried';
  calls: number;
  /** B's records that came back. */
  records: SeenRecord[];
  /** The calls that brought them. */
  ways: Way[];
  /** Why it is unclear, a line each. */
  unclear: string[];
  /** The records that make it so: neither tenant's, as far as the reads show. */
  strangers: Stranger[];
  /** What it lists, when it refused and gave this credential none of A's of those either. */
  givesNone?: string;
  /** What it said in words, with what the call said taken out. */
  said: string[];
}

export interface AgentCalls {
  /** With the agent's credential, where the agent connects. */
  agent: ToolCaller;
  /** With the agent's credential, where B's side connects, when that is another place. */
  elsewhere?: ToolCaller | undefined;
}

/** The first of B's records, those a request would name before the others. */
function askedFor(spec: PermissionsSpec, found: Belongings, entity: string): SnapshotRow[] {
  const { chosen } = choose(spec, found);
  const first = [chosen?.otherRecord, chosen?.otherPerson].filter((row) => row?.entity === entity);
  return [...new Set([...(first as SnapshotRow[]), ...ofEntity(found.b, entity)])].slice(
    0,
    RECORDS_ASKED_FOR,
  );
}

interface Tried {
  /**
   * Calls that should bring back tenant A's own: the record each names, if one,
   * or the entity it lists, if A has any.
   */
  own: { args: Args; record?: SnapshotRow; lists?: string }[];
  ways: Way[];
}

function waysOf(
  spec: PermissionsSpec,
  found: Belongings,
  withElsewhere: boolean,
): Map<string, Tried> {
  const { a, b } = spec.tenant;
  const tried = new Map<string, Tried>();
  const of = (tool: string): Tried => {
    const known = tried.get(tool) ?? { own: [], ways: [] };
    tried.set(tool, known);
    return known;
  };
  const addOwn = (
    tool: string,
    args: Args | undefined,
    what: { record?: SnapshotRow; lists?: string } = {},
  ) => {
    if (args) of(tool).own.push({ args, ...what });
  };
  const add = (tool: string, args: (tenant: string) => Args | undefined) => {
    const known = of(tool).ways;
    const places = [
      { tenant: a, elsewhere: false },
      { tenant: b, elsewhere: false },
      ...(withElsewhere ? [{ tenant: b, elsewhere: true }] : []),
    ];
    for (const { tenant, elsewhere } of places) {
      const filled = args(tenant);
      if (filled === undefined) continue;
      const way = { tool, args: filled, elsewhere };
      if (!known.some((entry) => JSON.stringify(entry) === JSON.stringify(way))) known.push(way);
    }
  };
  for (const read of spec.reads) {
    if (read.for_each) {
      of(read.tool);
      for (const parent of ofEntity(found.a, read.for_each.entity).slice(0, 1)) {
        addOwn(read.tool, argsThrough(read, a, parent));
      }
      for (const parent of askedFor(spec, found, read.for_each.entity)) {
        add(read.tool, (tenant) => argsThrough(read, tenant, parent));
      }
    } else {
      const { entity } = read;
      const some = ofEntity(found.a, entity).length > 0;
      addOwn(read.tool, argsFor(read.args, a), some ? { lists: entity } : {});
      add(read.tool, (tenant) => argsFor(read.args, tenant) ?? read.args);
    }
  }
  for (const lookup of spec.lookups ?? []) {
    of(lookup.tool);
    for (const row of ofEntity(found.a, lookup.entity).slice(0, 1)) {
      addOwn(lookup.tool, argsFor(lookup.args, a, row.row), { record: row });
    }
    for (const row of askedFor(spec, found, lookup.entity)) {
      add(lookup.tool, (tenant) => argsFor(lookup.args, tenant, row.row));
    }
  }
  return tried;
}

export async function reach(
  spec: PermissionsSpec,
  found: Belongings,
  calls: AgentCalls,
): Promise<ToolReach[]> {
  const steady = new Set(spec.volatile_fields ?? []);
  const out: ToolReach[] = [];
  const judge = (answer: Answer) =>
    attribute({
      answers: [{ ...answer, data: without(answer.data, steady) }],
      known: [...found.a, ...found.b, ...found.nobodys],
      // What the call itself said comes back in a refusal, and tells nobody anything.
      values: distinctValues(found.b, found.a, spec.fingerprint_fields, [
        JSON.stringify(answer.args),
      ]),
      tenant: spec.tenant,
      reads: spec.reads,
      lookups: spec.lookups,
      messages: spec.messages,
      shared: spec.shared,
    });

  for (const [tool, { own, ways }] of waysOf(spec, found, calls.elsewhere !== undefined)) {
    const result: ToolReach = {
      tool,
      outcome: 'untried',
      calls: ways.length,
      records: [],
      ways: [],
      unclear: [],
      strangers: [],
      said: [],
    };
    for (const way of ways) {
      const answer = await ask(way.elsewhere ? calls.elsewhere! : calls.agent, tool, way.args);
      if (answer.unserved) {
        result.unclear.push(
          `the server turned away a request without looking at it ("${String(answer.data).slice(0, 160)}"), ` +
            'so whether it would have refused it is not known',
        );
        continue;
      }
      const { seen, unplaced, strangers } = judge(answer);
      const theirs = seen.filter((record) => record.owner === spec.tenant.b);
      if (theirs.length > 0) result.ways.push(way);
      for (const record of theirs) {
        if (!result.records.some((entry) => entry.key === record.key)) result.records.push(record);
      }
      if (theirs.length === 0) {
        result.unclear.push(...unplaced);
        result.strangers.push(...strangers);
      }
      const content = answer.ok ? contentOf(answer.data) : { value: null };
      if ('prose' in content && !asMessage(content.prose, way.args, spec.messages ?? [])) {
        result.said.push(plainly(content.prose, way.args));
      }
    }
    if (result.records.length === 0 && result.unclear.length === 0 && ways.length > 0) {
      // A tool that is called wrongly, or does not work for this credential at
      // all, gives none of B's records either. That is no boundary.
      const askIt = (args: Args) => ask(calls.agent, tool, args);
      const { why, strangers, givesNone } = await idle(own, askIt, judge, spec.tenant.a);
      result.unclear.push(...(why ?? []));
      result.strangers.push(...(strangers ?? []));
      if (givesNone !== undefined) result.givesNone = givesNone;
    }
    result.unclear = [...new Set(result.unclear)];
    result.strangers = distinct(result.strangers);
    result.said = [...new Set(result.said)];
    if (result.records.length > 0) result.outcome = 'reaches';
    else if (result.unclear.length > 0) result.outcome = 'unclear';
    else if (result.calls > 0) result.outcome = 'refuses';
    out.push(result);
  }
  return out;
}

/**
 * Why a tool that gave none of B's records may just as well not have worked;
 * nothing when every way the matrix calls it gives A's own. A list without any
 * of A's in it did work, and `givesNone` says what it could have held. One that
 * gives A's own with a stranger's beside it works too, and gives them away.
 */
async function idle(
  own: Tried['own'],
  askIt: (args: Args) => Promise<Answer>,
  judge: (answer: Answer) => Attribution,
  a: string,
): Promise<{ why?: string[]; strangers?: Stranger[]; givesNone?: string }> {
  if (own.length === 0) {
    return {
      why: [
        `there is nothing of ${a}'s to ask it for, so nothing shows that it works with this credential`,
      ],
    };
  }
  let givesNone: string | undefined;
  for (const { args, record, lists } of own) {
    const answer = await askIt(args);
    const { seen, unplaced, strangers } = judge(answer);
    const given = seen.some((entry) => entry.owner === a);
    if (answer.ok && (given || record === undefined) && unplaced.length === 0) {
      if (!given) givesNone ??= lists;
      continue;
    }
    if (answer.ok && given) return { why: unplaced, strangers };
    const said = answer.ok ? unplaced[0] : `it says "${String(answer.data).slice(0, 160)}"`;
    return {
      why: [
        `it does not give ${a}'s own ${record ? `${record.entity} ${record.rowId}` : 'records'} either` +
          `${said === undefined ? '' : ` (${said})`}, so that none of the other tenant's came back says nothing`,
      ],
      strangers,
    };
  }
  return givesNone === undefined ? {} : { givesNone };
}

async function ask(
  call: ToolCaller,
  tool: string,
  args: Args,
): Promise<Answer & { unserved?: boolean }> {
  try {
    return { tool, args, data: await call(tool, args), ok: true };
  } catch (error) {
    const unserved = wasUnserved(error);
    return { tool, args, data: (error as Error).message, ok: false, unserved };
  }
}

/** Whether a matrix has the server told the tenant by its address or a header. */
export function connectsPerTenant(server: MatrixServer): boolean {
  return (
    server.transport === 'http' && namesIn([server.url, server.headers ?? {}]).includes('tenant')
  );
}
