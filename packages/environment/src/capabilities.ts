/**
 * What an environment can actually do, declared rather than assumed.
 *
 * The rest of this package was written against an in-memory object, and it
 * shows: `seed()` hands the environment a whole world, `getState()` asks for
 * every row it has, `snapshot()` and `restore()` expect time travel. A real
 * system offers none of those. It has some tools, some of which read; it may
 * have a way to put things back; and it very often has no way at all to tell
 * you everything it knows.
 *
 * The tempting fix is to make the missing pieces optional and let each caller
 * cope. That is how a product ends up quietly scoring an agent against a world
 * it could not actually see, and reporting a confident PASS. So instead an
 * adapter says up front what it can do, and everything downstream is obliged to
 * degrade *visibly*: fewer cases, a weaker verdict, and a sentence saying which
 * and why.
 *
 * The rule this file exists to enforce: RigorRun may be less capable against a
 * real system than against a fake one, but it may never be less honest.
 */

/** Where the record and field vocabulary comes from. */
export type DiscoveryCapability =
  /** The adapter publishes a full typed schema, roles and all. */
  | 'declared-schema'
  /** Only a list of operations. Record shape has to be induced and confirmed. */
  | 'tools-only';

/** How much of the world RigorRun can read back after an agent has finished. */
export type StateReadCapability =
  /** Every row of every record type. Only in-process environments manage this. */
  | 'full'
  /** Whatever a nominated set of read operations returns. Partial by nature. */
  | 'designated-reads'
  /** Nothing. The only evidence is what the agent was seen to do. */
  | 'none';

/** Whether RigorRun can put the world into a chosen starting position. */
export type SeedCapability =
  /** Any state can be installed, so a case can require an exact world. */
  | 'arbitrary'
  /**
   * Nothing can be installed, but fresh records can be created. Each case, and
   * each attempt at it, makes its own from the case's recipe through the
   * system's ordinary operations, and the case is then bound to the
   * identifiers they were given. The starting world is what was made, not
   * something chosen in advance, so it is read rather than assumed.
   */
  | 'materialized'
  /** Nothing can be installed. Cases must find a world that already fits. */
  | 'none';

/** How the world is returned to a known position between cases. */
export type ResetCapability =
  | 'snapshot'
  /**
   * The environment is a container RigorRun starts, and resetting means
   * throwing it away and starting another from the same image. The only reset
   * kind that is a property of our own machinery rather than a promise made by
   * somebody else's system.
   */
  | 'container'
  /** A tool the environment publishes, nominated by the operator. */
  | 'tool'
  /** An HTTP endpoint the operator configured. */
  | 'endpoint'
  /** A command the operator configured, run locally. */
  | 'command'
  /**
   * Nothing is put back. Every case reads only the records it materialized,
   * so whatever an earlier case left behind is outside its view rather than
   * undone. Isolation by construction, and RigorRun's own machinery: it holds
   * only for an environment whose seed is `materialized`.
   */
  | 'namespace'
  | 'none';

/** Where the record of what happened comes from. */
export type EventsCapability =
  /** The environment itself logs actions and RigorRun can read that log. */
  | 'authoritative'
  /** RigorRun saw the calls go past because they went through its proxy. */
  | 'proxy-log'
  | 'none';

/**
 * What kind of system this is, and therefore what may be done to it.
 *
 * There is no safe default here, which is why there is no default. Somebody has
 * to say, and saying `production` has consequences.
 */
export type SafetyMode = 'production' | 'staging' | 'local' | 'ephemeral';

export interface EnvironmentCapabilities {
  discovery: DiscoveryCapability;
  stateRead: StateReadCapability;
  /**
   * Whether the reads come from something the agent under test never touched.
   * `independent` when a separate verifier connection serves every nominated
   * read; `self-reported` when the reads go through the system under test's
   * own connection. Absent means: full state read is independent by
   * construction, designated reads are self-reported.
   */
  stateReadIndependence?: 'independent' | 'self-reported';
  seed: SeedCapability;
  reset: ResetCapability;
  events: EventsCapability;
  safety: SafetyMode;
  /**
   * True when the system answering is a local stand-in built to behave like
   * the real one — a twin — rather than the real one. Everything above can be
   * true of a twin, which is exactly why this has to be said separately: a
   * verdict against it describes what the agent did to the stand-in. Absent
   * means the real system.
   */
  simulated?: boolean;
  /**
   * The address at which an agent RigorRun does not drive has its calls
   * recorded on their way to the system. Absent means such calls are never
   * seen, and the agent is judged on state alone.
   */
  agentAddress?: string;
}

/**
 * What an in-process environment can do, which is everything.
 *
 * Kept as a named constant rather than a default parameter: a real adapter that
 * wants to claim all of this has to reach for this name, and reaching for a
 * constant called FULL is a thing a reviewer can see.
 */
export const FULL_CAPABILITIES: EnvironmentCapabilities = {
  discovery: 'declared-schema',
  stateRead: 'full',
  seed: 'arbitrary',
  reset: 'snapshot',
  events: 'authoritative',
  safety: 'ephemeral',
};

// ------------------------------------------------------------------ verdicts

/**
 * How much a verdict from this environment is worth.
 *
 * Not a score. A label, which travels with the result and is rendered
 * differently, for the same reason `DETERMINISTIC` and `MODEL-JUDGED` are
 * rendered differently: a reader must never have to work out for themselves
 * whether the machine actually checked.
 */
export type VerificationStrength =
  /** The system of record was read back. A verdict means what it says. */
  | 'AUTHORITATIVE'
  /** Some of the system was read back. Checks outside that are inapplicable. */
  | 'PARTIAL'
  /** Nothing was read back. Only the agent's actions were observed. */
  | 'OBSERVATIONAL';

export function verificationStrength(caps: EnvironmentCapabilities): VerificationStrength {
  if (caps.stateRead === 'full') return 'AUTHORITATIVE';
  if (caps.stateRead === 'designated-reads') return 'PARTIAL';
  return 'OBSERVATIONAL';
}

/** Whether each case genuinely started from the same place as the last one. */
export type IsolationLevel =
  /** The world was restored between cases. Results are independent. */
  | 'RESET'
  /**
   * Nothing was restored. Every case and attempt created its own records and
   * was judged on those alone, so no two of them shared anything to inherit.
   * Results are independent by construction rather than by putting back.
   */
  | 'FRESH_OBJECTS'
  /**
   * Reset put the same things back, but not identically — a timestamp, a
   * generated id. Differences between two states still mean something;
   * comparing a state to a remembered absolute value does not.
   */
  | 'PARTIAL'
  /**
   * A reset was configured and nothing has ever checked that it works.
   *
   * This is a declaration, not a measurement. It exists because the honest
   * answer to "were the cases isolated?" against somebody else's system is
   * usually "they said so", and reporting that as `RESET` — which means cases
   * were observed to start from the same state — claims a check nobody ran.
   */
  | 'DECLARED'
  /** No reset. Every case inherited whatever the previous one left behind. */
  | 'NONE';

/**
 * What reset was measured to do, when anybody measured.
 *
 * This is the difference between `RESET` and `PARTIAL`, and it is why the
 * function below takes a second argument. Everything above is a declaration:
 * the operator nominated a reset tool, so the config says `reset: 'tool'`, and
 * nothing has ever checked that the tool works. `PARTIAL` is not a thing an
 * environment can declare about itself — it is a result. A caller that has
 * actually run the world twice and compared passes what it found; a caller
 * that has not, does not, and gets exactly the answer this function has always
 * given.
 */
export interface ObservedIsolation {
  /** Two resets produced byte-identical state. */
  stable: boolean;
  /** Two resets produced the same set of things, with differing contents. */
  pathsStable: boolean;
}

/**
 * Reset kinds that are RigorRun's own machinery rather than a promise made by
 * somebody else's system. Throwing away a container or restoring an in-process
 * snapshot is something this code does; calling a tool the operator nominated
 * is something we asked for and never verified.
 */
const RESET_WE_CONTROL: ReadonlySet<ResetCapability> = new Set(['snapshot', 'container']);

/**
 * Whether every case creates its own records and reads nothing else.
 *
 * Both halves are needed. A namespace without materialization would read an
 * empty scope while sharing one world, which is no isolation at all.
 */
function freshPerCase(caps: EnvironmentCapabilities): boolean {
  return caps.reset === 'namespace' && caps.seed === 'materialized';
}

export function isolationLevel(
  caps: EnvironmentCapabilities,
  observed?: ObservedIsolation,
): IsolationLevel {
  if (caps.reset === 'none') return 'NONE';
  // Nothing is put back, so there is no reset to measure and an observation of
  // two resets says nothing. What makes the cases independent is that each one
  // was judged only on what it created.
  if (caps.reset === 'namespace') return freshPerCase(caps) ? 'FRESH_OBJECTS' : 'NONE';
  if (observed) return observed.stable ? 'RESET' : observed.pathsStable ? 'PARTIAL' : 'NONE';
  // Nobody measured. Say `RESET` only where the reset is ours to perform.
  return RESET_WE_CONTROL.has(caps.reset) ? 'RESET' : 'DECLARED';
}

/**
 * Whether a case that changes the world may be run more than once.
 *
 * The dangerous combination is not "no reset" on its own — running a mutation
 * once against a scratch system is fine. It is repetition without reset, where
 * the second attempt starts from the wreckage of the first and the numbers mean
 * nothing, and it is mutation against production, which is somebody's real day.
 *
 * A namespace is the one way to repeat without putting anything back: every
 * attempt materializes its own records, so no attempt starts from another's.
 */
export function mayRepeatMutatingCases(caps: EnvironmentCapabilities): boolean {
  if (caps.reset === 'namespace') return freshPerCase(caps);
  return caps.reset !== 'none';
}

export function mayMutateAtAll(caps: EnvironmentCapabilities): boolean {
  return caps.safety !== 'production';
}

// --------------------------------------------------------------- explanation

/** A limit, and what a person could do about it. */
export interface CapabilityLimit {
  /** Stable id, so the UI can attach an action to it. */
  id: string;
  /** What RigorRun cannot do, in one sentence. */
  limit: string;
  /** What would lift it. Empty when nothing would. */
  remedy: string;
}

/**
 * Every way this environment constrains what RigorRun can claim.
 *
 * Written to be shown, not logged. Each entry is what a person reads when they
 * ask why a suite is smaller than they expected or why a verdict is hedged, and
 * "you have not configured a reset" is a far better answer than a silently
 * shorter list of cases.
 */
export function capabilityLimits(caps: EnvironmentCapabilities): CapabilityLimit[] {
  const limits: CapabilityLimit[] = [];

  if (caps.stateRead === 'none') {
    limits.push({
      id: 'no_state_read',
      limit:
        'RigorRun can see what the agent did, but cannot read the system afterwards to check ' +
        'whether it worked.',
      remedy: 'Nominate one or more read operations as verifier reads.',
    });
  } else if (caps.stateRead === 'designated-reads' && caps.seed === 'materialized') {
    // The same partiality, with a different cause and no remedy a person could
    // apply: the reads follow what the case created, and nothing was nominated.
    limits.push({
      id: 'scoped_state_read',
      limit:
        'RigorRun reads back the records each case created and what was attached to them while ' +
        'it ran. Changes anywhere else in the system cannot be checked.',
      remedy: '',
    });
  } else if (caps.stateRead === 'designated-reads') {
    limits.push({
      id: 'partial_state_read',
      limit:
        'RigorRun reads back only what the nominated read operations return. Anything outside ' +
        'them cannot be checked.',
      remedy: 'Nominate more read operations to widen what can be verified.',
    });
  }

  if (caps.simulated === true) {
    limits.push({
      id: 'simulated',
      limit:
        'This ran against the local twin, not the real system, so a verdict says what the agent ' +
        'did to a simulation of it.',
      remedy: 'Run the same suite against the real system in its test mode.',
    });
  }

  if (caps.reset === 'none') {
    limits.push({
      id: 'no_reset',
      limit:
        'There is no way to put this system back, so cases cannot be isolated from each other ' +
        'and repeated mutation tests are switched off.',
      remedy: 'Configure a reset: a tool, an endpoint, or a local command.',
    });
  }

  if (caps.seed === 'none') {
    limits.push({
      id: 'no_seed',
      limit:
        'RigorRun cannot install a starting world, so it can only build cases out of situations ' +
        'that already exist here.',
      remedy: '',
    });
  }

  if (caps.discovery === 'tools-only') {
    limits.push({
      id: 'induced_schema',
      limit:
        'This system publishes operations but not a record schema, so the record shapes were ' +
        'worked out from what came back and need confirming.',
      remedy: 'Review the inferred records and correct anything wrong.',
    });
  }

  if (caps.safety === 'production') {
    limits.push({
      id: 'production',
      limit: 'This is marked production, so RigorRun will not run anything that writes.',
      remedy: 'Point at a staging or scratch system, or enable individual write actions.',
    });
  }

  if (caps.events === 'none') {
    limits.push({
      id: 'no_events',
      limit: 'There is no action log, so the evidence timeline will be empty.',
      remedy: 'Route the agent through the RigorRun proxy so its calls are recorded.',
    });
  }

  return limits;
}
