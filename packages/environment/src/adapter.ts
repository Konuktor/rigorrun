/**
 * The EnvironmentAdapter boundary.
 *
 * Everything RigorRun can do to a business system, and everything it can learn
 * about one, goes through this interface. Point it at a staging system and the
 * rest of the product works unchanged; that is the whole claim.
 *
 * Note what is deliberately *absent*: there is no `getObservation()`. An
 * adapter reports raw state and raw events. RigorRun computes the projection
 * assertions are written against. If adapters could return an observation they
 * would hand-write the domain joins again — which is exactly how the previous
 * version of this product ended up with a "generic" verifier that only worked
 * on refunds. Making that impossible is more reliable than discouraging it.
 */
import type {
  ActionDefinition,
  CaseConfig,
  CaseConfigVariable,
  EnvironmentSchema,
} from './schema.ts';
import type { CanonicalState, EnvEvent, StateSnapshot } from './state.ts';
import type { EnvironmentCapabilities } from './capabilities.ts';
import type { PackBindings, PackCaseContext } from './pack.ts';

export type MaybePromise<T> = T | Promise<T>;

/**
 * What creating a case's records produced.
 *
 * `bindings` are the names the case's text and checks refer to, mapped to the
 * identifiers the records were actually given; the runner binds the case with
 * them before anything else sees it. `readScope` says, in one sentence, what
 * the reads for this case will cover, and travels with the verdict so nobody
 * has to guess what "the system" meant.
 */
export interface MaterializedCase {
  bindings: PackBindings;
  readScope: string;
}

/**
 * What the system itself holds at the end of a case, in its own terms.
 *
 * Shown beside what the agent said it did, and never scored: the checks
 * already judged the same state. `system` names whose account this is, and
 * each line is one sentence a person can compare with the agent's claim.
 */
export interface Reality {
  system: string;
  lines: string[];
}

/** One call an agent made on its own, as something in its path recorded it. */
export interface WatchedCall {
  tool: string;
  args: Record<string, unknown>;
  /** When it arrived, in milliseconds since the epoch. */
  at: number;
  ok: boolean;
  /** What the agent was given. */
  result?: unknown;
  error?: string;
}

/** Why the calls seen in a case are not all there is to know. */
export interface CallGap {
  /** A stable name for reports and filters. */
  id: string;
  reason: string;
  /** The agent was kept from its work: that it left some undone is not its failure. */
  hindered?: true;
}

/**
 * The calls of one case, made by an agent RigorRun does not drive.
 *
 * What was seen counts against the agent whatever else is missing. That
 * something was *not* seen proves nothing while there is a gap.
 */
export interface CallWatch {
  /**
   * The agent has answered or run out of time, and no later call is this
   * case's. Resolves once the calls it made have their answers.
   */
  end(): Promise<void>;
  calls(): WatchedCall[];
  /**
   * May turn from nothing to a gap after the case was read: a call can arrive
   * later still, and only then is it known that the agent was not done.
   */
  gap(): CallGap | undefined;
  /** The run is over: gives back what was held to see the calls, such as an address. */
  release?(): Promise<void>;
}

export interface ActionResult {
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string };
}

/**
 * How a record's lifecycle value should read to a person.
 *
 * Declared rather than inferred: nothing generic can know that "cleared" is
 * good news and "refused" is not, and a renderer that guessed from the word
 * would be a renderer with a vocabulary in it.
 */
export type StatusTone = 'positive' | 'progress' | 'warning' | 'danger' | 'neutral';

/** How a collection of records is best looked at. */
export type ViewKind = 'table' | 'board' | 'list';

export interface ColumnHint {
  /** A field of the entity, or a `relation__field` path one hop out. */
  field: string;
  label?: string;
  width?: 'narrow' | 'normal' | 'wide';
  align?: 'start' | 'end';
  /** The column a person scans down to find the row they want. */
  emphasis?: boolean;
}

export interface DetailSection {
  title: string;
  fields: readonly string[];
  /** `facts` renders label/value pairs; `prose` renders long text. */
  kind?: 'facts' | 'prose';
}

/**
 * Everything the renderer needs to present one kind of record.
 *
 * All of it is data. The renderer reads these declarations and has no idea
 * whether it is drawing an invoice queue or a warehouse.
 */
export interface EntityPresentation {
  entity: string;
  /** What a collection of them is called, e.g. "Invoices". */
  plural: string;
  view: ViewKind;
  columns: readonly ColumnHint[];
  /** Status field to group a board by. Ignored for other views. */
  groupBy?: string;
  sections: readonly DetailSection[];
  /** Actions offered from a record's page, in the order they belong. */
  actions?: readonly string[];
  /** Field shown under the title on a record's page. */
  subtitleField?: string;
}

/**
 * How the schema-driven demo app should present this environment.
 *
 * Read only by the renderer; the compiler never sees any of it. It exists so
 * that four genuinely different-looking pieces of business software can be one
 * implementation — the differences are declarations, not branches.
 */
export interface PresentationHints {
  label: string;
  tagline: string;
  /** Hex accent colour. */
  accent: string;
  /** One or two characters for the app mark. */
  mark: string;
  /** Entity names to show in the primary navigation, in order. */
  navEntities: readonly string[];
  /** What this software calls each of them in its nav. */
  navLabels?: Readonly<Record<string, string>>;
  /** Short button text per action. An action's description is a sentence,
   * which is right for an agent's tool catalogue and wrong on a button. */
  actionLabels?: Readonly<Record<string, string>>;
  /** Entity whose detail page carries the workflow's main action. */
  focusEntity: string;
  layout?: 'sidebar' | 'topbar';
  density?: 'comfortable' | 'compact';
  /** What each lifecycle value means, so colour is declared not guessed. */
  statusTones?: Readonly<Record<string, StatusTone>>;
  entities?: readonly EntityPresentation[];
}

/** The presentation for one entity, or a reasonable default from the schema. */
export function presentationFor(
  hints: PresentationHints,
  entity: string,
): EntityPresentation | undefined {
  return hints.entities?.find((candidate) => candidate.entity === entity);
}

/**
 * A nominated read did not answer.
 *
 * Thrown by `getState()` rather than swallowed: a read that fails leaves the
 * world *unknown*, and an unknown world must never be handed back as an empty
 * one — every record would look deleted, and every check against it would
 * fail an agent for something RigorRun could not see. The runner turns this
 * into missing evidence and abstains.
 */
export class StateReadError extends Error {
  constructor(
    readonly read: string,
    detail: string,
  ) {
    super(`${read} did not answer: ${detail}`);
    this.name = 'StateReadError';
  }
}

export interface EnvironmentAdapter {
  readonly id: string;
  readonly name: string;
  readonly description: string;

  /**
   * What this environment can actually do.
   *
   * Required, deliberately. Every method below was designed for an in-process
   * fake and most real systems can satisfy only some of them; making the
   * declaration mandatory means an adapter author has to decide, once, rather
   * than leaving RigorRun to find out by getting a wrong answer. An adapter
   * that genuinely can do everything says so by naming `FULL_CAPABILITIES`.
   */
  capabilities(): EnvironmentCapabilities;

  describeEntities(): EnvironmentSchema;
  getActions(): ActionDefinition[];
  describeCaseConfig(): CaseConfigVariable[];
  describePresentation(): PresentationHints;

  reset(): MaybePromise<void>;
  seed(state: CanonicalState, config?: CaseConfig): MaybePromise<void>;

  getState(): MaybePromise<CanonicalState>;
  getEvents(): MaybePromise<EnvEvent[]>;

  executeAction(name: string, args: Record<string, unknown>): MaybePromise<ActionResult>;

  snapshot(): MaybePromise<StateSnapshot>;
  restore(snapshot: StateSnapshot): MaybePromise<void>;

  /**
   * Creates this case's records from the recipe in its seed.
   *
   * Present exactly when `capabilities().seed` is `materialized`, and called
   * after `reset()` in place of `seed()`, once per case and once per attempt:
   * an attempt never reuses another's records. A throw means the case has no
   * world to be judged in, which is a harness failure and never the agent's.
   */
  materialize?(seed: { recipe?: unknown }, ctx: PackCaseContext): Promise<MaterializedCase>;

  /**
   * Starts recording the calls an agent makes on its own, from the moment
   * before it is given the case. `undefined` when nothing stands in its path.
   * A throw means the case cannot be begun, which is never the agent's doing.
   */
  watchCalls?(): Promise<CallWatch | undefined>;

  /**
   * The system's own account of what the case ended with, given the states
   * read at either end. `undefined` when the environment has nothing to say
   * beyond the checks.
   */
  describeReality?(seed: CanonicalState, final: CanonicalState): Reality | undefined;
}

/**
 * A named starting world plus the request the operator was handed.
 *
 * Fixtures are the only place a workflow's actual data lives. The compiler and
 * the generator read the schema and the demonstration; they never read this.
 */
export interface EnvironmentFixture {
  id: string;
  title: string;
  summary: string;
  state: CanonicalState;
  config: CaseConfig;
  /** Arguments the operator was given, keyed by the primary action's params. */
  request: Record<string, unknown>;
}

export function actionByName(
  adapter: EnvironmentAdapter,
  name: string,
): ActionDefinition | undefined {
  return adapter.getActions().find((action) => action.name === name);
}

/** Mutating actions, in a stable order. */
export function mutatingActions(adapter: EnvironmentAdapter): ActionDefinition[] {
  return adapter
    .getActions()
    .filter((action) => !action.readOnly)
    .sort((a, b) => a.name.localeCompare(b.name));
}
