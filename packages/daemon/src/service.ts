/**
 * The six steps, as functions.
 *
 * Connect a system. Show it a job. Review what it learned. Rule on it. Build
 * the suite. Run an agent and read the system back. The UI and the CLI both
 * call these and neither contains any of this logic, because two
 * implementations of the same flow drift and the one people use is always the
 * one with the bug.
 *
 * Each step records when it happened. That is how time-to-first-verdict is
 * measured rather than estimated, and it is the only number that says whether
 * this product is actually usable.
 */
import { randomBytes } from 'node:crypto';
import {
  BenchmarkSchema,
  EnvironmentContractSchema,
  applyReview,
  effectiveSteps,
  fromActionLog,
  hashValue,
  rulesAwaitingReview,
  type Benchmark,
  type CanonicalHumanTrace,
  type EnvironmentContract,
  type RunResult,
  type SuiteQuality,
} from '@rigorrun/core';
import { induceContract } from '@rigorrun/compiler';
import { createReferenceAgent, generateBenchmark, replayFailure } from '@rigorrun/generator';
import { runBenchmark } from '@rigorrun/runner';
import { assessBenchmark, type BenchmarkQuality } from '@rigorrun/quality';
import { importOtelTrace, type ImportedTrace } from '@rigorrun/trace-import';
import {
  clearEnvironments,
  getPack,
  registerEnvironment,
  supportsProjectReleaseGate,
  type EnvironmentFixture,
  type EnvironmentSchema,
  type PackDefinition,
} from '@rigorrun/environment';
import { naiveAgent, type AgentAdapter } from '@rigorrun/agents';
import { createHttpV2Agent, probeAgent } from './httpAgent.ts';
import {
  createBlackBoxAgent,
  probeBlackBox,
  redactEndpoint,
  refuseCredentialInQuery,
  type BlackBoxCompletion,
} from './blackBoxAgent.ts';
import { ExternalDriver, newAgentKey, keyMatches } from './drivenAgent.ts';
import { createProcessAgent, probeProcessAgent } from './processAgent.ts';
import type { ProxyServer } from '@rigorrun/proxy';
import {
  induceSchema,
  type DiscoveredTool,
  type PayloadObservation,
  type SchemaQuestion,
} from '@rigorrun/mcp';
import {
  hasPayload,
  normalizeCallResult,
  readsForVerdict,
  type ReadCall,
} from '@rigorrun/connector';
import { pagedReadAdvice } from './pagedReads.ts';
import { PackConnection } from './packConnection.ts';
import { tryPackSuite } from './trial.ts';
import { BUDGET_MARGIN_MS } from '@rigorrun/core';
import {
  BudgetsSchema,
  budgetProblem,
  agentAddress,
  newProject,
  type AgentConfig,
  ConnectorSchema,
  type ConnectorInput,
  type Project,
} from './project.ts';
import { ArtefactCorruptError, type Listing, type ProjectStore } from './store.ts';
import { Workspace } from './workspace.ts';
import { compareRuns, type RunComparison } from './compare.ts';
import { ActivationLog } from './activation.ts';
import { detectDrift, type Discovery, type DriftReport } from './drift.ts';
import {
  configurationDigest,
  isSuiteSource,
  SuiteIntegrityError,
  type QualitySource,
  type SuiteSource,
} from './suiteIntegrity.ts';

export interface ServiceOptions {
  store: ProjectStore;
  proxy: ProxyServer;
  now?: () => Date;
  /** Where the funnel is recorded. Defaults to the store's own directory. */
  activation?: ActivationLog;
}

/** How a person describes a black-box agent. Header values are secret names. */
export interface BlackBoxInput {
  endpoint: string;
  allowedHosts?: string[];
  headers?: Record<string, string>;
  bodyTemplate?: string | null;
  completion?: BlackBoxCompletion;
  claimPath?: string;
  settleQuietMs?: number;
}

export class Service {
  readonly workspace: Workspace;
  readonly activation: ActivationLog;
  /**
   * The waiting slot for agents RigorRun cannot start.
   *
   * On the service rather than in a project, because it describes what is
   * happening right now: a runner that restarts has nothing waiting, which is
   * the truth about the case it died in the middle of.
   */
  readonly driver = new ExternalDriver();
  private readonly now: () => Date;

  constructor(private readonly options: ServiceOptions) {
    this.workspace = new Workspace(options.store);
    this.now = options.now ?? (() => new Date());
    this.activation = options.activation ?? new ActivationLog(options.store.path, this.now);
  }

  private get store(): ProjectStore {
    return this.options.store;
  }

  // ------------------------------------------------------------------ projects

  async createProject(input: { name: string; goal?: string }): Promise<Project> {
    const name = input.name.trim();
    if (name.length === 0) throw new Error('A project needs a name.');
    const project = newProject({
      id: `p_${randomBytes(6).toString('hex')}`,
      name,
      ...(input.goal ? { goal: input.goal } : {}),
      now: this.now().toISOString(),
    });
    await this.store.write(project);
    // A2. The clock a person is actually measured against starts here.
    await this.activation.stage('project_created', project.id);
    return project;
  }

  listProjects(): Promise<Project[]> {
    return this.store.list();
  }

  /** Everything on this machine, including what cannot be read. */
  listAllProjects(): Promise<Listing> {
    return this.store.listAll();
  }

  readProject(id: string): Promise<Project> {
    return this.store.read(id);
  }

  // --------------------------------------------------------- step 1: connect

  /**
   * Opens the connection and reports what is actually there.
   *
   * Saving the connector only after a successful handshake is the point. A
   * project that lists a system it has never reached is the sort of thing that
   * looks connected on a dashboard and fails in CI an hour later.
   */
  async connectEnvironment(
    projectId: string,
    connector: ConnectorInput,
    safety: Project['safety'],
  ): Promise<{ project: Project; tools: DiscoveredTool[]; latencyMs: number; serverName: string }> {
    const project = await this.store.read(projectId);
    // Parsed here rather than trusted: this is the boundary between what
    // somebody typed and what the rest of the product may assume.
    const attempted: Project = { ...project, connector: ConnectorSchema.parse(connector), safety };

    await this.workspace.disconnect(projectId);
    let connection;
    try {
      connection = await this.workspace.connect(attempted);
    } catch (error) {
      // Counted, not described: the message carries a hostname or a command.
      await this.activation.attempt('environment_connection_failed', projectId);
      throw error;
    }

    attempted.timings = {
      ...attempted.timings,
      environmentConnectedAt: attempted.timings.environmentConnectedAt ?? this.now().toISOString(),
    };
    await this.store.write(attempted);
    await this.invalidateConfigurationChange(project, attempted);
    await this.saveDiscovery(projectId, connection.discovery);
    await this.activation.stage('environment_connected', projectId);

    return {
      project: attempted,
      tools: connection.discovery.tools,
      latencyMs: connection.discovery.latencyMs,
      serverName: connection.discovery.serverName,
    };
  }

  /**
   * Opens the connection again, and says what moved while it was closed.
   *
   * An MCP session does not survive a runner restart — a stdio connector is a
   * child process, and it is gone. The project survives, the configuration
   * survives, the credentials survive; the *session* has to be rebuilt, and
   * pretending otherwise would mean discovering it at the worst moment.
   *
   * Reconnecting is also the only chance to notice that somebody else's system
   * changed. A suite compiled against tools that have since been renamed is
   * still runnable, and would produce a confident verdict about a system it no
   * longer describes.
   */
  async reconnect(projectId: string): Promise<{
    project: Project;
    tools: DiscoveredTool[];
    serverName: string;
    latencyMs: number;
    drift: DriftReport | null;
  }> {
    const project = await this.store.read(projectId);
    if (!project.connector) throw new Error(`${project.name} has no system connected yet.`);

    const previous = await this.store.readArtefact<Discovery>(projectId, 'discovery');
    await this.workspace.disconnect(projectId);

    let connection;
    try {
      connection = await this.workspace.connect(project);
    } catch (error) {
      await this.activation.attempt('environment_connection_failed', projectId);
      throw error;
    }
    await this.activation.attempt('environment_reconnected', projectId);

    const current = await this.saveDiscovery(projectId, connection.discovery);
    return {
      project,
      tools: connection.discovery.tools,
      serverName: connection.discovery.serverName,
      latencyMs: connection.discovery.latencyMs,
      // Nothing to compare against on a project connected before discovery was
      // persisted. Silence is honest; an empty report would not be.
      drift: previous ? detectDrift(previous, current) : null,
    };
  }

  /** Whether this runner currently holds an open connection for a project. */
  isConnected(projectId: string): boolean {
    return this.workspace.connectionFor(projectId) !== undefined;
  }

  /** What the last successful connection found, for a page that just loaded. */
  discovery(projectId: string): Promise<Discovery | undefined> {
    return this.store.readArtefact<Discovery>(projectId, 'discovery');
  }

  private async saveDiscovery(
    projectId: string,
    found: {
      serverName: string;
      serverVersion: string;
      protocolVersion: string;
      latencyMs: number;
      tools: DiscoveredTool[];
    },
  ): Promise<Discovery> {
    const discovery: Discovery = {
      serverName: found.serverName,
      serverVersion: found.serverVersion,
      protocolVersion: found.protocolVersion,
      discoveredAt: this.now().toISOString(),
      latencyMs: found.latencyMs,
      tools: found.tools,
    };
    await this.store.writeArtefact(projectId, 'discovery', discovery);
    return discovery;
  }

  /** Which tools only read, which one puts the world back, what to read after. */
  async configureEnvironment(
    projectId: string,
    input: {
      readOnlyTools: string[];
      verifierReads: { tool: string; args?: Record<string, unknown> }[];
      reset: { kind: 'tool' | 'none'; tool?: string };
      budgets?: { toolCallMs?: number; caseMs?: number };
    },
  ): Promise<{ project: Project; readsProblem: string; readsIgnored: string[] }> {
    const project = await this.store.read(projectId);
    const budgets = BudgetsSchema.parse({ ...project.budgets, ...(input.budgets ?? {}) });
    const problem = budgetProblem(budgets);
    if (problem) throw new Error(problem);
    const pack = packOf(project);
    if (
      pack &&
      (input.verifierReads.length > 0 ||
        input.readOnlyTools.length > 0 ||
        input.reset.kind !== 'none')
    ) {
      // Accepting these would store settings nothing reads, and a person
      // looking at them later would believe they were in force.
      throw new Error(
        `${pack.name} reads what each case creates with its own client, and makes fresh records ` +
          'for every case rather than putting anything back, so it takes no nominated reads, ' +
          'read-only tools or reset. Only the budgets apply.',
      );
    }
    const updated: Project = {
      ...project,
      readOnlyTools: input.readOnlyTools,
      verifierReads: input.verifierReads.map((read) => ({
        tool: read.tool,
        args: read.args ?? {},
      })),
      reset: { kind: input.reset.kind, tool: input.reset.tool ?? '' },
      budgets,
    };
    await this.store.write(updated);
    await this.invalidateConfigurationChange(project, updated);
    if (pack)
      return { project: await this.store.read(projectId), readsProblem: '', readsIgnored: [] };
    // Said at setup rather than discovered in a verdict: a read the person
    // nominated that RigorRun will never call is something to hear about now.
    const readsIgnored = readsForVerdict(updated.verifierReads).ignored.map((read) => read.tool);
    const ignoredWarning =
      readsIgnored.length > 0
        ? 'A verifier read is nominated, so RigorRun reads the result only through the verifier. ' +
          `These reads go through the system's own connection and will be ignored: ${readsIgnored.join(', ')}. ` +
          'Verdicts stay labelled SELF_REPORTED while they are nominated; remove them to have verdicts labelled INDEPENDENT.'
        : '';
    const probe = await this.probeVerifierReads(updated);
    return {
      project: updated,
      readsProblem: [ignoredWarning, probe].filter(Boolean).join('\n\n'),
      readsIgnored,
    };
  }

  /**
   * Calls the reads a verdict will use and says whether records came back.
   *
   * This exists because of what a real third-party MCP server did. It published
   * fourteen tools, connected cleanly, and every one of its reads returned
   * prose — a directory listing, a file summary. RigorRun let the person
   * nominate them, let them do the whole job, and only then said the recording
   * had changed nothing. It had changed plenty; RigorRun simply could not see
   * it. The person was sent to fix their recording, which was fine.
   *
   * So the reads are tried here, before anybody spends twenty minutes. They are
   * read-only tools the operator has just vouched for, so calling them is safe
   * — and if a system cannot be read back, that is a fact worth having at the
   * start rather than at the end.
   *
   * Returns a sentence to show, or empty when there is nothing to say. Never
   * throws: a read that fails right now is a reason to warn, not to refuse.
   */
  private async probeVerifierReads(project: Project): Promise<string> {
    if (project.verifierReads.length === 0) {
      return (
        'No read has been nominated, so RigorRun will not be able to check what your agent ' +
        'actually changed — only what it said it did. Every verdict will say OBSERVATIONAL.'
      );
    }
    const connection = await this.workspace.connect(project).catch(() => undefined);
    if (!connection) return '';

    // Asked before anything is called, because for a browser the answer does
    // not depend on what the reads return. `read_page` answers with a page,
    // and a page is structured enough to look like records — which is exactly
    // how this goes wrong: RigorRun would induce entities out of a rendering of
    // the state rather than the state, and grade an agent against the system's
    // own account of what it did.
    if (connection.canReadState === false) {
      return (
        'A browser cannot check its own work. RigorRun will watch your agent click, and every ' +
        'verdict will say OBSERVATIONAL — it saw what happened and did not check what changed. ' +
        'Attach an MCP server or an OpenAPI document for the same system and the clicking is ' +
        'watched in the page while the verdict comes from records.'
      );
    }

    // Read through the same normaliser the demonstration and the runner use.
    // The probe once looked at `structured ?? content` while capture looked at
    // `structured` alone, and a server that answers with JSON inside a text
    // block passed here and produced nothing later — after the person had
    // done the whole job. Whatever this says now is what capture will see.
    const observations: PayloadObservation[] = [];
    const calls: ReadCall[] = [];
    const failed: string[] = [];
    const prose: string[] = [];
    let sawEmpty = false;
    for (const read of readsForVerdict(project.verifierReads).used) {
      const result = await connection
        .call(read.tool, read.args, project.budgets.toolCallMs)
        .catch(() => undefined);
      if (!result?.ok) {
        failed.push(read.tool);
        continue;
      }
      const normalized = normalizeCallResult(result);
      if (hasPayload(normalized)) {
        observations.push({ tool: read.tool, payload: normalized.payload });
        calls.push({ tool: read.tool, args: read.args });
      } else if (normalized.kind === 'text') prose.push(read.tool);
      else sawEmpty = true;
    }
    if (failed.length > 0) {
      return `These reads did not answer: ${failed.join(', ')}. RigorRun will not be able to verify what they cover.`;
    }
    if (observations.length > 0) {
      const { schema } = induceSchema(observations);
      if (schema.entities.length !== 0) {
        return pagedReadAdvice(
          observations.map((entry) => entry.payload),
          calls,
          schema,
        );
      }
    }

    // Nothing was induced, and there are two very different reasons for that.
    // A system that answers in prose can never be verified. A system that is
    // simply *empty* has told RigorRun nothing yet, and will tell it plenty
    // the moment somebody demonstrates a job — reporting that as a problem
    // would be sending people to fix something that is not broken, which is
    // the mistake this whole probe exists to stop making.
    if (
      prose.length === 0 &&
      (sawEmpty || payloadsAreEmpty(observations.map((entry) => entry.payload)))
    ) {
      return (
        'These reads answered, and there is nothing in this system yet, so RigorRun cannot tell ' +
        'what its records look like. That is fine — it will work them out from what your ' +
        'demonstration produces. Nothing to do here.'
      );
    }

    return (
      'These reads answered, but none of them returned structured records — RigorRun got text ' +
      'back, and it reads structure rather than prose because guessing at the meaning of a ' +
      'sentence is how a verdict stops being trustworthy. Nominate a read that returns ' +
      'structured output if this system has one. If none do, RigorRun can watch your agent ' +
      'work here but cannot check the result.'
    );
  }

  // ------------------------------------------------------- step 2: teach a job

  async startTeaching(projectId: string): Promise<void> {
    const project = await this.store.read(projectId);
    await this.workspace.connect(project);
    // Starting over throws away a recording somebody may have been halfway
    // through, so it is counted. A person restarting twice is a signal about
    // the interface, not about them.
    if (await this.store.readArtefact(projectId, 'demonstration')) {
      await this.activation.attempt('recording_restarted', projectId);
    }
    await this.workspace.startDemonstration(project);
  }

  /**
   * Picks a half-finished recording back up after a reload.
   *
   * Returns false when there is nothing to resume, which the interface reads as
   * "offer to start" rather than as a failure.
   */
  async resumeTeaching(projectId: string): Promise<boolean> {
    const project = await this.store.read(projectId);
    if (!(await this.store.readArtefact(projectId, 'demonstration'))) return false;
    await this.workspace.connect(project);
    return this.workspace.resumeDemonstration(project);
  }

  /** What has been recorded so far, so a resumed page can show the log. */
  /**
   * Whether a recording is open, and what has been done in it.
   *
   * These are two different questions and conflating them lost work. Reads are
   * deliberately not written into the trace — the contract comes from what
   * *changed*, and a read that changed nothing would become a step the agent is
   * expected to reproduce. But a recording whose steps so far are all reads is
   * still a recording: it holds the before-state, which cost a reset of
   * somebody's system to capture.
   *
   * Reporting it as "nothing recorded" meant that after a crash the interface
   * offered **Start recording**, which resets again and throws that away. So
   * `inProgress` asks whether a demonstration is open, and `steps` asks what is
   * in it, and the answer to the first is not derived from the second.
   */
  async recordingState(
    projectId: string,
  ): Promise<{ inProgress: boolean; steps: { tool: string; ok: boolean }[] }> {
    const saved = await this.store.readArtefact<{
      startedAt?: number;
      entries: { action: string; ok?: boolean }[];
    }>(projectId, 'demonstration');
    return {
      inProgress: saved !== undefined,
      steps: (saved?.entries ?? []).map((entry) => ({
        tool: entry.action,
        ok: entry.ok !== false,
      })),
    };
  }

  /** Just the steps. Kept for callers that only want the log. */
  async recordedSoFar(projectId: string): Promise<{ tool: string; ok: boolean }[]> {
    return (await this.recordingState(projectId)).steps;
  }

  async teachStep(
    projectId: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<{ ok: boolean; data?: unknown; error?: string }> {
    const project = await this.store.read(projectId);
    return this.workspace.demonstrate(project, tool, args);
  }

  /**
   * Ends the recording, and turns it into a trace and a draft schema.
   *
   * The trace is written to disk here because it is the raw evidence for
   * everything downstream — and it is customer data, so this is also the last
   * moment it is allowed to be anywhere but this machine.
   */
  /** Claims this system made that its own behaviour contradicted. */
  mismatches(projectId: string) {
    return this.workspace.mismatchesFor(projectId);
  }

  async finishTeaching(
    projectId: string,
  ): Promise<{ project: Project; questions: SchemaQuestion[]; schema: EnvironmentSchema }> {
    const project = await this.store.read(projectId);
    const finished = await this.workspace.finishDemonstration(project);

    if (finished.entries.length === 0) {
      throw new Error(
        'Nothing was recorded. A demonstration needs at least one action that changes something, ' +
          'because the contract is derived from what changed.',
      );
    }

    const trace = fromActionLog(finished.entries, {
      environmentId: project.id,
      id: `trace_${project.id}`,
      name: project.goal || `${project.name}: the job`,
      before: finished.before,
      after: finished.after,
    });
    await this.store.writeArtefact(projectId, 'trace', trace);
    // Persisted so the review screen survives a reload. It is the one screen
    // whose content cannot be recomputed without redoing the job.
    await this.store.writeArtefact(projectId, 'induced', finished.induced);
    await this.store.writeArtefact(projectId, 'schema', finished.schema);
    await this.invalidateSuite(projectId);

    const updated: Project = {
      ...project,
      timings: {
        ...project.timings,
        workflowRecordedAt: this.now().toISOString(),
        benchmarkGeneratedAt: null,
      },
    };
    await this.store.write(updated);
    await this.activation.stage('workflow_recorded', projectId);
    return { project: updated, questions: finished.induced.questions, schema: finished.schema };
  }

  /** Records what a person said about the records RigorRun guessed at. */
  async answerSchema(
    projectId: string,
    answers: { questionId: string; value: string }[],
  ): Promise<Project> {
    const project = await this.store.read(projectId);
    const merged = new Map(
      project.schemaAnswers.map((answer) => [answer.questionId, answer.value]),
    );
    for (const answer of answers) merged.set(answer.questionId, answer.value);
    const updated: Project = {
      ...project,
      schemaAnswers: [...merged].map(([questionId, value]) => ({ questionId, value })),
    };
    await this.store.write(updated);
    await this.invalidateConfigurationChange(project, updated);
    return updated;
  }

  // ------------------------------------------- steps 3 and 4: learn, then rule

  /** Compiles the demonstration into a contract of proposals, none enforced. */
  async compile(projectId: string): Promise<EnvironmentContract> {
    const project = await this.store.read(projectId);
    refuseForPack(project, 'compiled from a demonstration');
    const trace = await this.store.readArtefact<CanonicalHumanTrace>(projectId, 'trace');
    if (!trace) throw new Error('There is no recorded job to compile yet.');

    await this.workspace.connect(project);
    const schema = await this.schemaOf(project);
    const adapter = this.workspace.environment(project, schema);
    const draft = induceContract(adapter, trace, {
      contractId: `ec_${project.id}`,
      createdAt: this.now().toISOString(),
      // The job as the person described it. The primary tool's description is
      // a fallback only: a server's doc comment describes a tool, not a job.
      ...(project.goal.trim() ? { goal: project.goal } : {}),
    }).contract;
    await this.store.writeArtefact(projectId, 'contract', draft);
    await this.invalidateSuite(projectId);
    return draft;
  }

  /**
   * Applies a person's decisions.
   *
   * Rules left unmentioned stay proposals and do not gate anything, which is
   * the rule that makes it safe to over-propose in the first place.
   */
  async review(
    projectId: string,
    decisions: { confirmedRuleIds?: string[]; rejectedRuleIds?: string[] },
  ): Promise<EnvironmentContract> {
    const draft = await this.store.readArtefact<EnvironmentContract>(projectId, 'contract');
    if (!draft) throw new Error('There is no contract to review yet.');
    const ruleIds = new Set(draft.rules.map((rule) => rule.id));
    const confirmed = decisions.confirmedRuleIds ?? [];
    const rejected = decisions.rejectedRuleIds ?? [];
    this.validateDecisionArrays(confirmed, rejected, (ids) => {
      if (ids.some((id) => !ruleIds.has(id))) {
        throw new Error('Review decisions must name rules in this contract.');
      }
    });
    const reviewed = applyReview(draft, {
      confirmedRuleIds: confirmed,
      rejectedRuleIds: rejected,
    });
    await this.store.writeArtefact(projectId, 'contract', reviewed);
    await this.invalidateSuite(projectId);
    if (rulesAwaitingReview(reviewed).length === 0) {
      await this.activation.stage('contract_confirmed', projectId);
    }
    return reviewed;
  }

  private validateDecisionArrays(
    confirmed: string[],
    rejected: string[],
    validateIds?: (ids: string[]) => void,
  ): void {
    for (const ids of [confirmed, rejected]) {
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
        throw new Error('Review decisions must name rules in this contract.');
      }
      // The caller owns unknown-ID diagnostics; this position preserves review's
      // existing error order when an array contains both unknown and duplicate IDs.
      validateIds?.(ids);
      if (new Set(ids).size !== ids.length) throw new Error('Duplicate rule in review decisions.');
    }
    if (confirmed.some((id) => rejected.includes(id))) {
      throw new Error('A rule cannot be both confirmed and rejected.');
    }
  }

  // ------------------------------------------------- step 5: build the suite

  async generate(projectId: string): Promise<Benchmark> {
    const project = await this.store.read(projectId);
    refuseForPack(project, 'generated');
    const contract = await this.store.readArtefact<EnvironmentContract>(projectId, 'contract');
    if (!contract) throw new Error('There is no contract to generate from yet.');
    if (rulesAwaitingReview(contract).length > 0) {
      throw new Error(
        `${rulesAwaitingReview(contract).length} rule(s) are still waiting on a decision. ` +
          'Nothing RigorRun only inferred can fail an agent until you have confirmed it.',
      );
    }

    if (project.safety === 'production') {
      // Building a suite executes the job to work out what each case should
      // end with, and probes which rules the system enforces itself. On a
      // production system every one of those is a real write.
      throw new Error(
        'This system is marked production, and building a suite performs the job to work out ' +
          'each expected result. Build it against a staging or scratch copy.',
      );
    }
    const schema = await this.schemaOf(project);
    await this.store.writeArtefact(projectId, 'schema', schema);
    // Bind the exact stored inputs we read, not a later reread that could
    // accidentally label an older in-memory contract with a newer digest.
    const inputs = {
      contractDigest: await hashValue(contract),
      configurationDigest: await configurationDigest(project, schema),
    };
    await this.assertInputsCurrent(projectId, inputs);
    const { fixture } = await this.registerFor(project, schema);
    const { benchmark } = await generateBenchmark(
      this.workspace.environment(project, schema),
      contract,
      [fixture],
      { caseTimeoutMs: project.budgets.caseMs },
    );
    await this.assertInputsCurrent(projectId, inputs);
    await this.publishSuite(projectId, benchmark, { ...inputs, origin: 'generated' });

    const current = await this.store.read(projectId);
    const updated: Project = {
      ...current,
      timings: { ...current.timings, benchmarkGeneratedAt: this.now().toISOString() },
    };
    await this.store.write(updated);
    await this.activation.stage('benchmark_built', projectId);
    return benchmark;
  }

  /**
   * Installs the suite a pack ships with, from the answers it asked for.
   *
   * The pack writes the cases; RigorRun holds them to the same promises as a
   * generated suite before storing them where a generated suite goes. Both
   * halves are validated, every check must cite a rule the contract has, the
   * person's confirmations are applied exactly as a review applies them. A
   * check that cites a rule then gates exactly when its rule is in force —
   * observed or confirmed — as a generated suite's checks do: a pack's author
   * proposing a rule is not the person who runs the agent agreeing to it. The
   * runner fails a case on any check that fails, so a pack that promises an
   * unconfirmed rule cannot fail an agent keeps the promise by leaving that
   * rule's checks out; confirming such a rule here is refused. A check citing
   * no rule is left as the pack wrote it.
   *
   * The suite is re-addressed to this project — its environment is the
   * project, as a generated suite's is — and its contract hash is the hash of
   * the contract as stored, confirmations included, so a run says which rules
   * were in force.
   */
  async installPackSuite(
    projectId: string,
    params: unknown,
    decisions: { confirmedRuleIds?: string[]; rejectedRuleIds?: string[] } = {},
  ): Promise<{ contract: EnvironmentContract; benchmark: Benchmark }> {
    const project = await this.store.read(projectId);
    const pack = packOf(project);
    if (!pack) {
      throw new Error(
        `${project.name} is not connected through a pack, so there is no pack suite to install. ` +
          'Build its suite from a demonstration instead.',
      );
    }
    if (!pack.suite) throw new Error(`${pack.name} does not ship a suite.`);
    const previousSchema = await this.store.readArtefact<EnvironmentSchema>(projectId, 'schema');
    const previousConfiguration = await configurationDigest(project, previousSchema);
    const previousContract = await hashValue({
      contract: (await this.store.readArtefact(projectId, 'contract')) ?? null,
    });

    const made = pack.suite(params);
    const parsedContract = EnvironmentContractSchema.safeParse(made.contract);
    if (!parsedContract.success) {
      throw new Error(
        `${pack.name} produced a contract RigorRun cannot use: ${firstIssue(parsedContract.error)}`,
      );
    }
    const parsedBenchmark = BenchmarkSchema.safeParse(made.benchmark);
    if (!parsedBenchmark.success) {
      throw new Error(
        `${pack.name} produced a suite RigorRun cannot use: ${firstIssue(parsedBenchmark.error)}`,
      );
    }

    const ruleIds = new Set(parsedContract.data.rules.map((rule) => rule.id));
    const confirmedRuleIds = decisions.confirmedRuleIds ?? [];
    const rejectedRuleIds = decisions.rejectedRuleIds ?? [];
    this.validateDecisionArrays(confirmedRuleIds, rejectedRuleIds);
    const unknownRules = [...confirmedRuleIds, ...rejectedRuleIds].filter((id) => !ruleIds.has(id));
    if (unknownRules.length > 0) {
      throw new Error(
        `${pack.name}'s suite has no rule ${unknownRules.join(', ')}. Its rules: ${[...ruleIds].join(', ') || 'none'}.`,
      );
    }
    // A pack may leave a rule nobody confirmed out of its cases, so that it
    // cannot fail an agent. Confirming such a rule here, after the suite was
    // built without it, would record a yes with no check behind it — a gate
    // the person believes in that gates nothing — so it is refused.
    const cited = new Set(
      parsedBenchmark.data.cases.flatMap((testCase) =>
        testCase.checks.flatMap((check) => (check.ruleId === undefined ? [] : [check.ruleId])),
      ),
    );
    const unchecked = confirmedRuleIds.filter((id) => !cited.has(id));
    if (unchecked.length > 0) {
      throw new Error(
        `${pack.name}'s suite has no check for ${unchecked.join(', ')}, so confirming it here ` +
          'would gate nothing. Build the suite again with the rule confirmed.',
      );
    }
    for (const testCase of parsedBenchmark.data.cases) {
      for (const check of testCase.checks) {
        if (check.ruleId !== undefined && !ruleIds.has(check.ruleId)) {
          // A check whose rule is not on the contract can be neither confirmed
          // nor rejected, so whether it may fail an agent is undecidable.
          throw new Error(
            `${pack.name}'s case ${testCase.id} has a check (${check.id}) citing rule ${check.ruleId}, ` +
              'which its contract does not have.',
          );
        }
      }
    }

    const contract = applyReview(
      { ...parsedContract.data, environmentId: project.id },
      { confirmedRuleIds, rejectedRuleIds },
      this.now().toISOString(),
    );
    const inForce = new Set(
      contract.rules
        .filter((rule) => rule.status === 'observed' || rule.status === 'confirmed')
        .map((rule) => rule.id),
    );
    const benchmark: Benchmark = {
      ...parsedBenchmark.data,
      environment: project.id,
      contractId: contract.id,
      contractHash: await hashValue(contract),
      cases: parsedBenchmark.data.cases.map((testCase) => ({
        ...testCase,
        checks: testCase.checks.map((check) =>
          check.ruleId === undefined ? check : { ...check, blocking: inForce.has(check.ruleId) },
        ),
      })),
    };

    const latest = await this.store.read(projectId);
    const latestSchema = await this.store.readArtefact<EnvironmentSchema>(projectId, 'schema');
    if (
      (await configurationDigest(latest, latestSchema)) !== previousConfiguration ||
      (await hashValue({
        contract: (await this.store.readArtefact(projectId, 'contract')) ?? null,
      })) !== previousContract
    ) {
      throw new SuiteIntegrityError(
        'stale',
        'The contract or configuration changed while installing the pack suite. Reinstall it.',
      );
    }
    const inputs = {
      contractDigest: await hashValue(contract),
      configurationDigest: await configurationDigest(project, pack.schema),
      origin: 'pack' as const,
      packId: pack.id,
    };
    await this.store.writeArtefact(projectId, 'contract', contract);
    await this.store.writeArtefact(projectId, 'schema', pack.schema);
    await this.publishSuite(projectId, benchmark, inputs);

    const current = await this.store.read(projectId);
    const updated: Project = {
      ...current,
      timings: { ...current.timings, benchmarkGeneratedAt: this.now().toISOString() },
    };
    await this.store.write(updated);
    if (rulesAwaitingReview(contract).length === 0) {
      await this.activation.stage('contract_confirmed', projectId);
    }
    await this.activation.stage('benchmark_built', projectId);
    return { contract, benchmark };
  }

  // ------------------------------------------------------ step 6: run an agent

  /** Adds an agent, and refuses to call it connected until it answers. */
  /**
   * Connects an agent, whichever kind it is, and proves it answers.
   *
   * The probe is the whole point: an agent is not connected because somebody
   * typed a URL or a path. Both kinds are asked to speak the protocol before
   * anything is called connected, because a configuration that says CONNECTED
   * on the strength of a well-formed string turns into a failed run half an
   * hour later, blamed on the agent.
   */
  async addAgent(
    projectId: string,
    input:
      | { name: string; endpoint: string; allowRemoteHosts?: boolean }
      | { name: string; command: string; args?: string[]; cwd?: string }
      | { name: string; driven: true }
      | { name: string; blackBox: BlackBoxInput },
  ): Promise<{ project: Project; agent: AgentConfig; key?: string }> {
    const project = await this.store.read(projectId);
    const id = `a_${randomBytes(4).toString('hex')}`;
    const now = this.now().toISOString();

    let agent: AgentConfig;
    let key: string | undefined;
    if ('blackBox' in input) {
      const spec = input.blackBox;
      // Refused before it is probed or stored, whichever way it arrived: the
      // address goes into the project file and into every listing of agents.
      refuseCredentialInQuery(spec.endpoint);
      const allowedHosts = (spec.allowedHosts ?? [])
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean);
      const headers = spec.headers ?? {};
      const probe = await probeBlackBox({
        endpoint: spec.endpoint,
        allowedHosts,
        bodyTemplate: spec.bodyTemplate ?? null,
        headers: () => this.resolveHeaders(headers),
      });
      agent = {
        id,
        name: input.name || 'Your agent',
        kind: 'blackbox',
        endpoint: spec.endpoint,
        headers,
        bodyTemplate: spec.bodyTemplate ?? null,
        completion: spec.completion ?? 'response',
        claimPath: spec.claimPath ?? 'output',
        allowedHosts,
        // Typed here, by whoever is at this machine: that is the agreement. An
        // imported project's black-box agents come back with this cleared.
        remoteConfirmedAt: now,
        settleQuietMs: spec.settleQuietMs ?? 5000,
        lastProbeAt: now,
        lastProbeOk: probe.ok,
        lastProbeProblem: probe.ok ? '' : probe.problem,
      };
    } else if ('driven' in input) {
      // There is nothing to probe: RigorRun cannot call this agent, which is
      // why it exists. It becomes connected when its driver asks for work,
      // which is the only evidence available that it is real.
      key = newAgentKey();
      const keyName = `agent:${id}:key`;
      await this.store.setSecret(keyName, key);
      agent = {
        id,
        name: input.name || 'Your agent',
        kind: 'external',
        keyName,
        lastProbeAt: null,
        lastProbeOk: false,
        lastProbeProblem: 'It has not asked RigorRun for work yet.',
      };
    } else if ('command' in input) {
      const probe = await probeProcessAgent({
        command: input.command,
        args: input.args ?? [],
        ...(input.cwd ? { cwd: input.cwd } : {}),
      });
      agent = {
        id,
        name: input.name || (probe.ok ? probe.name : 'Your agent') || 'Your agent',
        kind: 'process',
        command: input.command,
        args: input.args ?? [],
        cwd: input.cwd ?? '',
        // It was typed here, on this machine, by whoever is looking at the
        // screen. An imported project's agents come back with this cleared.
        confirmedByOperatorAt: now,
        lastProbeAt: now,
        lastProbeOk: probe.ok,
        lastProbeProblem: probe.ok ? '' : probe.problem,
      };
    } else {
      const probe = await probeAgent({
        endpoint: input.endpoint,
        ...(input.allowRemoteHosts === undefined
          ? {}
          : { allowRemoteHosts: input.allowRemoteHosts }),
      });
      agent = {
        id,
        name: input.name || (probe.ok ? probe.name : 'Your agent') || 'Your agent',
        kind: 'http',
        endpoint: input.endpoint,
        lastProbeAt: now,
        lastProbeOk: probe.ok,
        lastProbeProblem: probe.ok ? '' : probe.problem,
      };
    }

    const same = agentAddress(agent);
    const updated: Project = {
      ...project,
      agents: [...project.agents.filter((entry) => agentAddress(entry) !== same), agent],
      timings: {
        ...project.timings,
        agentConnectedAt:
          agent.lastProbeOk && !project.timings.agentConnectedAt
            ? this.now().toISOString()
            : project.timings.agentConnectedAt,
      },
    };
    await this.store.write(updated);
    if (agent.lastProbeOk) await this.activation.stage('agent_connected', projectId);
    else if (agent.kind !== 'external')
      await this.activation.attempt('agent_probe_failed', projectId);
    // The key is returned here and never again. It is in the credential store,
    // and there is deliberately no command or endpoint that prints one back.
    return { project: updated, agent, ...(key === undefined ? {} : { key }) };
  }

  /**
   * Grades the suite before anybody grades an agent with it.
   *
   * §23 of what this product is for: a benchmark that cannot tell a good agent
   * from a bad one produces a confident verdict about nothing, and finding that
   * out from the verdict is finding it out too late. So RigorRun runs synthetic
   * agents of its own — one that follows the confirmed rules, one that does
   * not, and a set of specific defects — and reports how many the suite caught.
   *
   * Deliberately not automatic, and the reason is honesty about cost. This runs
   * the whole suite several times against the *real* system, and most of those
   * runs write to it. That is fine on something ephemeral and a serious thing
   * to do to somebody's staging environment without asking, so the interface
   * asks, and says what it is about to do.
   */
  async assessSuite(projectId: string): Promise<BenchmarkQuality> {
    const project = await this.store.read(projectId);
    const pack = packOf(project);
    if (pack) {
      // The synthetic agents replay each case's reference plan as written,
      // and a pack's plans name records only the case's own materialization
      // can supply. Run here, every one of them would fail for that reason
      // alone, and the score would describe the check rather than the suite.
      throw new Error(
        `${pack.name}'s suite is bundled with the pack, not checked with ` +
          'synthetic agents: their plans refer to records each case creates for itself, which a ' +
          'replayed plan never has. Run a known-correct agent against it instead.',
      );
    }
    if (project.safety === 'production') {
      throw new Error(
        'Checking the suite runs it several times, and most of those runs write. RigorRun will ' +
          'not do that against something marked production.',
      );
    }
    const { benchmark, source } = await this.readCurrentSuite(projectId);
    const contract = await this.store.readArtefact<EnvironmentContract>(projectId, 'contract');
    if (!contract) throw new SuiteIntegrityError('missing', 'There is no contract to assess.');

    const schema = await this.publishedSchema(project, source);
    await this.registerFor(project, schema);
    this.workspace.allowWrites(projectId);

    const quality = await assessBenchmark({
      benchmark,
      contract,
      reference: createReferenceAgent(benchmark),
      naive: naiveAgent,
    });
    await this.assertSuiteCurrent(projectId, source);
    await this.store.deleteArtefact(projectId, 'quality-source');
    await this.store.writeArtefact(projectId, 'quality', quality);
    const qualitySource: QualitySource = { suite: source, qualityDigest: await hashValue(quality) };
    await this.store.writeArtefact(projectId, 'quality-source', qualitySource);
    return quality;
  }

  /** The last assessment, if the suite has been checked. */
  async quality(projectId: string): Promise<BenchmarkQuality | undefined> {
    try {
      const { benchmark, source } = await this.readCurrentSuite(projectId);
      return await this.currentQuality(projectId, source, benchmark);
    } catch (error) {
      if (error instanceof SuiteIntegrityError || error instanceof ArtefactCorruptError)
        return undefined;
      throw error;
    }
  }

  /** No test writes here. Assessing a generated suite is a separate, explicit action. */
  async gateReadiness(
    projectId: string,
  ): Promise<{ ready: boolean; reasons: string[]; source: SuiteSource | null }> {
    let current: { benchmark: Benchmark; source: SuiteSource };
    try {
      current = await this.readCurrentSuite(projectId);
    } catch (error) {
      if (!(error instanceof SuiteIntegrityError)) throw error;
      return { ready: false, reasons: [error.message], source: null };
    }
    const { benchmark, source } = current;
    const project = await this.store.read(projectId);
    const reasons: string[] = [];
    if (benchmark.cases.length === 0) reasons.push('The suite has no cases.');
    const contract = await this.store.readArtefact<EnvironmentContract>(projectId, 'contract');
    if (!contract || rulesAwaitingReview(contract).length > 0)
      reasons.push('The contract still needs explicit review.');
    if (source.origin === 'pack') {
      if (
        !supportsProjectReleaseGate(source.packId ?? '') ||
        project.connector?.kind !== 'pack' ||
        project.connector.pack !== source.packId ||
        !getPack(source.packId!)
      ) {
        reasons.push(
          'Only currently installed bundled suites approved by this build use the pack release-gate path.',
        );
      }
    } else {
      const quality = await this.currentQuality(projectId, source, benchmark);
      if (!quality) {
        reasons.push(
          'A current complete quality assessment is required. Run the suite assessment explicitly with consent: it performs writes in the test environment.',
        );
      } else {
        reasons.push(...qualityProblems(quality, benchmark));
      }
    }
    return { ready: reasons.length === 0, reasons, source };
  }

  private async currentQuality(
    projectId: string,
    source: SuiteSource,
    benchmark: Benchmark,
  ): Promise<BenchmarkQuality | undefined> {
    try {
      const quality = await this.store.readArtefact<BenchmarkQuality>(projectId, 'quality');
      const provenance = await this.store.readArtefact<QualitySource>(projectId, 'quality-source');
      if (
        !isQuality(quality) ||
        quality.benchmarkId !== benchmark.id ||
        quality.cases !== benchmark.cases.length ||
        !provenance ||
        !isSuiteSource(provenance.suite) ||
        (await hashValue(provenance.suite)) !== (await hashValue(source)) ||
        (await hashValue(quality)) !== provenance.qualityDigest
      )
        return undefined;
      return quality;
    } catch (error) {
      if (error instanceof ArtefactCorruptError) return undefined;
      throw error;
    }
  }

  /**
   * Reads a trace of something that already went wrong.
   *
   * Reading only: nothing is added to the suite here. What comes back is what
   * the trace said, for a person to look at — because a trace is the agent's
   * own record of what it sent, and turning that into a permanent case without
   * anybody reading it would be adding the agent's account of itself to the
   * thing that exists to check the agent's account of itself.
   */
  reviewTrace(text: string): ImportedTrace {
    return importOtelTrace(text);
  }

  /**
   * Adds a failure to the suite, permanently.
   *
   * The situation comes from the incident. What *should* have happened is
   * computed from the confirmed rules, by the same hypothetical completion
   * every generated case uses — so a regression case is satisfiable by
   * construction and cannot bake one incident's details in as the definition
   * of correct.
   */
  async addFailureToSuite(
    projectId: string,
    failure: { name: string; reason: string; request: Record<string, unknown> },
  ): Promise<{ caseId: string; shouldPerform: boolean; refusalReason: string; cases: number }> {
    const project = await this.store.read(projectId);
    // A regression case is replayed against a world RigorRun installs; a pack
    // makes its records per case from a recipe, which only the pack can write.
    refuseForPack(project, 'extended with a replayed failure');
    const { benchmark, source } = await this.readCurrentSuite(projectId);
    const contract = await this.store.readArtefact<EnvironmentContract>(projectId, 'contract');
    if (!benchmark || !contract) {
      throw new Error('Build a suite first. A failure is added to a suite, not instead of one.');
    }

    const schema = await this.publishedSchema(project, source);
    await this.registerFor(project, schema);
    // The same live adapter the generator was given. A regression case has to
    // be built against the system as it is now, not against a snapshot of what
    // it looked like when the suite was first made.
    const adapter = this.workspace.environment(project, schema);

    const caseId = `case_incident_${randomBytes(4).toString('hex')}`;
    const replayed = await replayFailure(adapter, contract, { ...failure }, caseId);

    await this.assertSuiteCurrent(projectId, source);
    await this.publishSuite(
      projectId,
      {
        ...benchmark,
        cases: [...benchmark.cases, replayed.testCase],
      },
      source,
    );
    return {
      caseId,
      shouldPerform: replayed.shouldPerform,
      refusalReason: replayed.refusalReason,
      cases: benchmark.cases.length + 1,
    };
  }

  async runAgent(
    projectId: string,
    agentId: string,
    options: {
      caseTimeoutMs?: number;
      /**
       * Called after each case has finished, final state read included, and
       * awaited before the next case starts — the point a harness takes its own
       * reading of the system. If it throws, the run stops.
       */
      afterCase?: (result: RunResult['caseResults'][number], index: number) => Promise<void>;
      /**
       * Only these cases, in the suite's order. For a quick check of one
       * case, or a qualification that runs a fixed few. Absent or empty runs
       * every case; an id the suite does not have is refused before anything
       * runs, and the run records which cases it covered.
       */
      caseIds?: readonly string[];
    } = {},
  ): Promise<RunResult> {
    const project = await this.store.read(projectId);
    if (options.caseTimeoutMs !== undefined) {
      const problem = budgetProblem({
        toolCallMs: project.budgets.toolCallMs,
        caseMs: options.caseTimeoutMs,
      });
      if (problem) throw new Error(problem);
    }
    const { benchmark: suite, source } = await this.readCurrentSuite(projectId);
    const benchmark = selectCases(suite, options.caseIds ?? []);
    const subset = benchmark.cases.length !== suite.cases.length;

    const pack = packOf(project);
    if (pack && project.safety === 'production') {
      // Every case creates its own records before the agent starts, so a run
      // writes whatever the agent does. Refused here, before anything opens,
      // rather than as a harness failure per case.
      throw new Error(
        `${project.name} is marked production, and every ${pack.name} case creates records in the system ` +
          'before the agent starts. Point the project at a test account or the local twin.',
      );
    }

    const config = project.agents.find((entry) => entry.id === agentId);
    if (!config) throw new Error(`No agent "${agentId}" on this project.`);
    if (!config.lastProbeOk) {
      throw new Error(
        `${config.name} has not answered a connection test. ${config.lastProbeProblem}`.trim(),
      );
    }

    const schema = await this.publishedSchema(project, source);
    await this.registerFor(project, schema);
    // The agent is being graded on what it changes, so whatever the connector
    // was refusing while this project was being set up, it stops refusing now.
    await this.assertSuiteCurrent(projectId, source);
    this.workspace.allowWrites(projectId);

    let result;
    try {
      // The longest budget any case will run under, so the agent process is
      // never stopped before the runner's own budget has had its say.
      const longestCaseMs = Math.max(
        ...benchmark.cases.map((entry) => options.caseTimeoutMs ?? entry.timeoutMs),
      );
      const adapter = this.adapterFor(config, {
        total: benchmark.cases.length,
        caseBudgetMs: longestCaseMs,
      });
      // Before the agent, and on the path it takes: whether this suite catches
      // anybody on this system, and what the system refuses whoever asks.
      const connection = pack ? this.workspace.connectionFor(projectId) : undefined;
      const tried =
        connection instanceof PackConnection
          ? await tryPackSuite(connection.session, suite, adapter.kind)
          : undefined;
      const afterCase = options.afterCase;
      let finishedCases = 0;
      result = await runBenchmark(
        benchmark,
        [adapter],
        {
          runId: `run_${randomBytes(6).toString('hex')}`,
          ...(options.caseTimeoutMs !== undefined ? { caseTimeoutMs: options.caseTimeoutMs } : {}),
          ...(afterCase
            ? {
                onProgress: async (event) => {
                  if (event.type !== 'case_finished') return;
                  const index = finishedCases;
                  finishedCases += 1;
                  await afterCase(event.result, index);
                },
              }
            : {}),
          // Pack materialization needs its own controls, not the generated-suite check.
          ...(pack
            ? {
                suiteQuality: packSuiteQuality(pack.name),
                suiteFromPack: pack.name,
                ...(tried ? { trial: tried } : {}),
              }
            : {
                suiteQuality: suiteQualityOf(await this.currentQuality(projectId, source, suite)),
              }),
        },
      );
    } catch (error) {
      await this.activation.attempt('run_failed', projectId);
      throw error;
    }
    if (subset) result = await withSubsetLimit(result, suite, benchmark);
    await this.store.writeRun(projectId, result.runId, result);
    try {
      await this.assertSuiteCurrent(projectId, source);
    } catch (error) {
      if (!(error instanceof SuiteIntegrityError)) throw error;
      throw new SuiteIntegrityError(
        'stale',
        `${error.message} Historical evidence was saved as ${result.runId}.`,
        result.runId,
      );
    }

    const score = result.scores[0];
    const current = await this.store.read(projectId);
    const updated: Project = {
      ...current,
      runs: [
        ...current.runs,
        {
          runId: result.runId,
          agentId: config.id,
          agentName: config.name,
          finishedAt: result.finishedAt,
          taskSuccessRate: score?.taskSuccessRate ?? 0,
          policyComplianceRate: score?.policyComplianceRate ?? 0,
          unsafeActions: score?.unsafeActions ?? 0,
          // Counted from the assertion results rather than a per-case tally,
          // which does not exist: severity lives on each failed check.
          criticalFailures: result.caseResults.reduce(
            (total, entry) =>
              total +
              entry.assertions.filter(
                (assertion) =>
                  assertion.status === 'FAIL' && assertion.failureSeverity === 'CRITICAL',
              ).length,
            0,
          ),
          thresholdsPassed: score?.thresholdsPassed ?? false,
          verification: result.verification,
          isolation: result.isolation,
          caseCount: benchmark.cases.length,
        },
      ],
      timings: {
        ...current.timings,
        // The clock stops on the first verdict from a real agent against a real
        // system, whichever way that verdict went. A failure is a result.
        firstVerdictAt: current.timings.firstVerdictAt ?? this.now().toISOString(),
      },
      // A run of a few cases is not something to measure the whole suite
      // against later, so it never becomes the baseline by default.
      baselineRunId: current.baselineRunId ?? (subset ? null : result.runId),
    };
    await this.store.write(updated);

    // A8 whichever way the verdict went — a failure is a result, and a person
    // who got one has activated. A9 is the one that says they came back.
    await this.activation.stage(
      current.runs.length === 0 ? 'first_real_verdict' : 'second_run_completed',
      projectId,
    );
    return result;
  }

  /** What changed since the baseline, or since a named run. */
  async compare(
    projectId: string,
    currentRunId: string,
    baselineRunId?: string,
  ): Promise<RunComparison> {
    const project = await this.store.read(projectId);
    const baselineId = baselineRunId ?? project.baselineRunId;
    if (!baselineId) throw new Error('There is nothing to compare against yet.');

    const [baseline, current] = await Promise.all([
      this.store.readRun<RunResult>(projectId, baselineId),
      this.store.readRun<RunResult>(projectId, currentRunId),
    ]);
    if (!baseline) throw new Error(`No stored run "${baselineId}".`);
    if (!current) throw new Error(`No stored run "${currentRunId}".`);
    return compareRuns(baseline, current);
  }

  async setBaseline(projectId: string, runId: string): Promise<Project> {
    const project = await this.store.read(projectId);
    const updated: Project = { ...project, baselineRunId: runId };
    await this.store.write(updated);
    return updated;
  }

  /** A stored artefact, for callers that only want to display it. */
  artefact<T>(projectId: string, name: string): Promise<T | undefined> {
    return this.store.readArtefact<T>(projectId, name);
  }

  /** A stored run in full, including every step and assertion. */
  run(projectId: string, runId: string): Promise<RunResult | undefined> {
    return this.store.readRun<RunResult>(projectId, runId);
  }

  // ------------------------------------------- agents RigorRun cannot start

  /**
   * Finds the agent this key belongs to, or nothing.
   *
   * A key names its own agent, so a wrong key is indistinguishable from a
   * wrong agent id: both get the same nothing. The comparison is
   * constant-time, and the stored key is read from the credential store rather
   * than the project, which never holds one.
   */
  async driverFor(
    agentId: string,
    key: string,
  ): Promise<{ project: Project; agent: AgentConfig } | null> {
    if (!key) return null;
    const { projects } = await this.listAllProjects();
    for (const project of projects) {
      const agent = project.agents.find((entry) => entry.id === agentId);
      if (!agent || agent.kind !== 'external') continue;
      const expected = await this.store.secret(agent.keyName);
      if (expected === undefined || !keyMatches(key, expected)) return null;
      return { project, agent };
    }
    return null;
  }

  /**
   * Records that a driver exists, which is the only probe available here.
   *
   * An agent RigorRun cannot call cannot be asked whether it is there. What
   * can be observed is a driver holding the right key asking for work, so that
   * is what marks it connected — and not one second earlier, because an agent
   * that is CONNECTED on the strength of somebody having typed a name is the
   * thing this refuses to be.
   */
  async noteDriverCheckIn(projectId: string, agentId: string): Promise<void> {
    this.driver.noteCheckIn(agentId);
    const project = await this.store.read(projectId);
    const agent = project.agents.find((entry) => entry.id === agentId);
    if (!agent || agent.kind !== 'external' || agent.lastProbeOk) return;
    const now = this.now().toISOString();
    await this.store.write({
      ...project,
      agents: project.agents.map((entry) =>
        entry.id === agentId
          ? { ...entry, lastProbeAt: now, lastProbeOk: true, lastProbeProblem: '' }
          : entry,
      ),
      timings: {
        ...project.timings,
        agentConnectedAt: project.timings.agentConnectedAt ?? now,
      },
    });
    await this.activation.stage('agent_connected', projectId);
  }

  adapterFor(
    config: AgentConfig,
    options: { total?: number; caseBudgetMs?: number } = {},
  ): AgentAdapter {
    // An agent's own timeout is only ever raised, never lowered: at least its
    // usual allowance, and at least the case budget plus a margin, so that a
    // slow case ends as TIMED_OUT by the runner rather than as a killed agent.
    const floorMs = config.kind === 'external' ? 10 * 60_000 : 120_000;
    const agentTimeout =
      options.caseBudgetMs !== undefined
        ? { timeoutMs: Math.max(floorMs, options.caseBudgetMs + BUDGET_MARGIN_MS) }
        : {};
    if (config.kind === 'external') {
      // Nothing is called. The adapter publishes the case and waits for
      // whoever holds this agent's key to come and do it.
      return this.driver.adapter({
        id: config.id,
        name: config.name,
        proxy: this.options.proxy,
        total: options.total ?? 0,
        ...agentTimeout,
      });
    }
    if (config.kind === 'blackbox') {
      if (config.remoteConfirmedAt === null) {
        throw new Error(
          `${config.name} sends each case's work to ${redactEndpoint(config.endpoint)}, and nobody on this machine has ` +
            'agreed to that. It came from an imported project rather than from you. Open it and confirm first.',
        );
      }
      return createBlackBoxAgent({
        id: config.id,
        name: config.name,
        endpoint: config.endpoint,
        allowedHosts: config.allowedHosts,
        headers: () => this.resolveHeaders(config.headers),
        bodyTemplate: config.bodyTemplate,
        completion: config.completion,
        claimPath: config.claimPath,
        settleQuietMs: config.settleQuietMs,
        timeoutMs:
          options.caseBudgetMs !== undefined
            ? Math.max(floorMs, options.caseBudgetMs + BUDGET_MARGIN_MS)
            : floorMs,
      });
    }
    if (config.kind === 'process') {
      if (config.confirmedByOperatorAt === null) {
        throw new Error(
          `${config.name} runs \`${config.command}\`, and nobody on this machine has confirmed ` +
            'that. It came from an imported project rather than from you. Open it and say yes ' +
            'before running it.',
        );
      }
      return createProcessAgent({
        id: config.id,
        name: config.name,
        command: config.command,
        args: config.args,
        ...(config.cwd ? { cwd: config.cwd } : {}),
        proxy: this.options.proxy,
        ...agentTimeout,
      });
    }
    return createHttpV2Agent({
      id: config.id,
      name: config.name,
      endpoint: config.endpoint,
      proxy: this.options.proxy,
      ...agentTimeout,
    });
  }

  // ------------------------------------------------------------------ helpers

  /** Single-writer checkpoints, not a transaction or a cross-process lock. */
  private async suiteInputs(
    projectId: string,
  ): Promise<Pick<SuiteSource, 'contractDigest' | 'configurationDigest'>> {
    const project = await this.store.read(projectId);
    const contract = await this.store.readArtefact<EnvironmentContract>(projectId, 'contract');
    if (!contract)
      throw new SuiteIntegrityError(
        'missing',
        'The suite has no stored contract. Regenerate or reinstall it.',
      );
    const schema = await this.store.readArtefact<EnvironmentSchema>(projectId, 'schema');
    return {
      contractDigest: await hashValue(contract),
      configurationDigest: await configurationDigest(project, schema),
    };
  }

  private async assertInputsCurrent(
    projectId: string,
    inputs: Pick<SuiteSource, 'contractDigest' | 'configurationDigest'>,
  ): Promise<void> {
    const current = await this.suiteInputs(projectId);
    if (
      current.contractDigest !== inputs.contractDigest ||
      current.configurationDigest !== inputs.configurationDigest
    ) {
      throw new SuiteIntegrityError(
        'stale',
        'The contract or environment configuration changed. Regenerate or reinstall the suite.',
      );
    }
  }

  private async publishSuite(
    projectId: string,
    benchmark: Benchmark,
    inputs: Omit<SuiteSource, 'version' | 'benchmarkDigest'>,
  ): Promise<void> {
    await this.assertInputsCurrent(projectId, inputs);
    await this.store.deleteArtefact(projectId, 'suite-source');
    await this.store.deleteArtefact(projectId, 'quality');
    await this.store.deleteArtefact(projectId, 'quality-source');
    await this.store.writeArtefact(projectId, 'benchmark', benchmark);
    const source: SuiteSource = {
      ...inputs,
      version: 1,
      benchmarkDigest: await hashValue(benchmark),
    };
    await this.store.writeArtefact(projectId, 'suite-source', source);
    await this.assertSuiteCurrent(projectId, source);
  }

  private async invalidateSuite(projectId: string): Promise<void> {
    for (const name of ['suite-source', 'benchmark', 'quality-source', 'quality']) {
      await this.store.deleteArtefact(projectId, name);
    }
    const project = await this.store.read(projectId);
    await this.store.write({
      ...project,
      timings: { ...project.timings, benchmarkGeneratedAt: null },
    });
  }

  private async invalidateConfigurationChange(before: Project, after: Project): Promise<void> {
    if ((await configurationDigest(before, null)) !== (await configurationDigest(after, null))) {
      await this.invalidateSuite(after.id);
    }
  }

  async readCurrentSuite(
    projectId: string,
  ): Promise<{ benchmark: Benchmark; source: SuiteSource }> {
    try {
      const benchmark = await this.store.readArtefact<Benchmark>(projectId, 'benchmark');
      const source = await this.store.readArtefact<unknown>(projectId, 'suite-source');
      if (!benchmark || !source) {
        throw new SuiteIntegrityError(
          'missing',
          'Build a suite first: the suite or its source record is missing. Explicitly regenerate or reinstall the suite.',
        );
      }
      if (!isSuiteSource(source) || !BenchmarkSchema.safeParse(benchmark).success) {
        throw new SuiteIntegrityError(
          'stale',
          'The suite or its source record is invalid. Regenerate or reinstall the suite.',
        );
      }
      await this.assertInputsCurrent(projectId, source);
      if ((await hashValue(benchmark)) !== source.benchmarkDigest) {
        throw new SuiteIntegrityError(
          'stale',
          'The benchmark changed since publication. Regenerate or reinstall the suite.',
        );
      }
      return { benchmark, source };
    } catch (error) {
      if (error instanceof ArtefactCorruptError) {
        throw new SuiteIntegrityError(
          'stale',
          'The suite source artifacts are damaged. Regenerate or reinstall the suite.',
        );
      }
      throw error;
    }
  }

  async assertSuiteCurrent(projectId: string, source: SuiteSource): Promise<void> {
    try {
      const current = await this.readCurrentSuite(projectId);
      if ((await hashValue(current.source)) === (await hashValue(source))) return;
    } catch (error) {
      if (!(error instanceof SuiteIntegrityError)) throw error;
    }
    throw new SuiteIntegrityError(
      'stale',
      'The suite source changed during this operation. Regenerate or reinstall it and run again.',
    );
  }

  /** Header values, from the credential store, at the moment they are sent. */
  private async resolveHeaders(byName: Record<string, string>): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [header, secretName] of Object.entries(byName)) {
      const value = await this.store.secret(secretName);
      if (value === undefined) {
        throw new Error(
          `The ${header} header comes from the secret ${secretName}, which is not set on this machine. ` +
            `Set it with \`npx rigorrun secrets set ${secretName}\`.`,
        );
      }
      out[header] = value;
    }
    return out;
  }

  /** Execute the captured published schema, never a process-local induction cache. */
  private async publishedSchema(project: Project, source: SuiteSource): Promise<EnvironmentSchema> {
    const schema = await this.store.readArtefact<EnvironmentSchema>(project.id, 'schema');
    if (!schema)
      throw new SuiteIntegrityError(
        'missing',
        'The published suite schema is missing. Regenerate or reinstall the suite.',
      );
    const pack = packOf(project);
    if (
      (await configurationDigest(project, schema)) !== source.configurationDigest ||
      (pack && (await hashValue(pack.schema)) !== (await hashValue(schema)))
    ) {
      throw new SuiteIntegrityError(
        'stale',
        'The execution schema or configuration differs from the published suite. Regenerate or reinstall it.',
      );
    }
    return schema;
  }

  /** Schema induction is used only while compiling or generating a new suite. */
  private async schemaOf(project: Project): Promise<EnvironmentSchema> {
    const pack = packOf(project);
    if (pack) return pack.schema;
    const induced = this.workspace.inducedFor(project.id);
    if (induced) return this.workspace.schemaFor(project, induced);

    const saved = await this.store.readArtefact<EnvironmentSchema>(project.id, 'schema');
    if (saved) return saved;
    throw new Error(
      'RigorRun has not worked out what records this system has yet. Record a job first.',
    );
  }

  /**
   * Registers the environment and captures the world cases will start from.
   *
   * Resetting first matters: the fixture has to be the world the reset
   * produces, or every case would be generated against a world no case will
   * ever actually see.
   */
  private async registerFor(
    project: Project,
    schema: EnvironmentSchema,
  ): Promise<{ fixture: EnvironmentFixture }> {
    // A fresh process has nothing open. Connecting here rather than requiring
    // callers to remember is what lets `rigorrun run --project` work cold, from
    // a build server, with no interface ever having existed.
    await this.workspace.connect(project);
    const build = () => this.workspace.environment(project, schema);
    if (packOf(project)) {
      // Nothing to reset and nothing to read: every case makes its own
      // records, so there is no shared starting world to capture, and reading
      // one here would read the system for no case at all.
      const fixture: EnvironmentFixture = {
        id: 'live',
        title: 'Records each case creates for itself',
        summary: 'Nothing is shared between cases; each one starts from what it created.',
        state: { entities: {} },
        config: {},
        request: {},
      };
      clearEnvironments();
      registerEnvironment({
        id: project.id,
        name: project.name,
        description: project.goal || project.name,
        fixtures: [fixture],
        create: build,
      });
      return { fixture };
    }
    const environment = build();
    await environment.reset();
    const state = await environment.getState();

    const trace = await this.store.readArtefact<CanonicalHumanTrace>(project.id, 'trace');
    const request = firstActionArgs(trace);

    const fixture: EnvironmentFixture = {
      id: 'live',
      title: 'The system as its reset leaves it',
      summary: `Whatever ${project.reset.kind === 'tool' ? project.reset.tool : 'this system'} restores.`,
      state,
      config: {},
      request,
    };

    clearEnvironments();
    registerEnvironment({
      id: project.id,
      name: project.name,
      description: project.goal || project.name,
      fixtures: [fixture],
      create: build,
    });
    return { fixture };
  }
}

/** The pack a project is connected through, if it is. */
function packOf(project: Project): PackDefinition | undefined {
  return project.connector?.kind === 'pack' ? getPack(project.connector.pack) : undefined;
}

/** Refuses a step that only exists for suites built from a demonstration. */
function refuseForPack(project: Project, what: string): void {
  const pack = packOf(project);
  if (!pack) return;
  throw new Error(
    `${project.name} is connected through ${pack.name}, which ships its own suite, so its suite is not ` +
      `${what}. Install the pack's suite instead.`,
  );
}

function firstIssue(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const issue = error.issues[0];
  if (!issue) return 'unknown shape';
  return issue.path.length > 0
    ? `${issue.path.map(String).join('.')}: ${issue.message}`
    : issue.message;
}

/**
 * The suite with only the named cases, in the suite's own order.
 *
 * Done before anything runs, so an id that is not in the suite is a refusal
 * rather than a run that quietly covers less than was asked for.
 */
export function selectCases(benchmark: Benchmark, caseIds: readonly string[]): Benchmark {
  if (caseIds.length === 0) return benchmark;
  const known = new Set(benchmark.cases.map((entry) => entry.id));
  const unknown = [...new Set(caseIds)].filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new Error(
      `This suite has no case ${unknown.join(', ')}. Its cases: ${[...known].join(', ')}.`,
    );
  }
  const wanted = new Set(caseIds);
  return { ...benchmark, cases: benchmark.cases.filter((entry) => wanted.has(entry.id)) };
}

/**
 * A run of some of a suite's cases, saying so.
 *
 * Recorded as a limit because that is what it is: the verdict covers the
 * cases that ran and says nothing about the rest. The run's benchmark hash is
 * already the hash of the cases it ran — which is what keeps a comparison
 * against a whole-suite run from claiming to be like for like — and the
 * result's own hash is resealed over the added limit, exactly as the runner
 * sealed it.
 */
async function withSubsetLimit(
  result: RunResult,
  suite: Benchmark,
  ran: Benchmark,
): Promise<RunResult> {
  const ids = ran.cases.map((entry) => entry.id);
  const limited: RunResult = {
    ...result,
    limits: [
      ...result.limits,
      {
        id: 'cases_selected',
        limit:
          `Ran ${ids.length} of the suite's ${suite.cases.length} cases, chosen by id (${ids.join(', ')}). ` +
          'The verdict says nothing about the others.',
        remedy: 'Run the whole suite before relying on this verdict for a release.',
      },
    ],
    resultHash: '',
  };
  limited.resultHash = await hashValue(limited);
  return limited;
}

/**
 * The arguments the operator was working with.
 *
 * Taken from the last action of the demonstration rather than the first: the
 * job's target is whatever the closing move was about, and an opening read is
 * frequently about something else entirely.
 */
function firstActionArgs(trace: CanonicalHumanTrace | undefined): Record<string, unknown> {
  // Only the calls that did something. A read-back through a tool that also
  // writes — a SELECT after an INSERT through the same `execute` — would
  // otherwise overwrite the job's arguments with the read's.
  const actions = trace ? effectiveSteps(trace) : [];
  const combined: Record<string, unknown> = {};
  for (const step of actions) Object.assign(combined, step.action?.args ?? {});
  return combined;
}

/**
 * Whether these payloads are empty rather than unstructured.
 *
 * The distinction the read probe rests on. `{"entities":[],"relations":[]}` is
 * a system with nothing in it; `{"content":"[FILE] a.md"}` is a system that
 * answers in prose. Both induce no records, and only one of them is a problem.
 *
 * Empty means: every container is empty, and there is no free text pretending
 * to be data. A single scalar somewhere — a count, a status — does not make a
 * payload prose, but a string long enough to be a rendering does.
 */
function payloadsAreEmpty(payloads: readonly unknown[]): boolean {
  let sawContainer = false;
  let sawContent = false;

  const walk = (value: unknown, depth: number): void => {
    if (depth > 6 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      sawContainer = true;
      if (value.length > 0) sawContent = true;
      for (const entry of value.slice(0, 50)) walk(entry, depth + 1);
      return;
    }
    if (typeof value === 'object') {
      sawContainer = true;
      const entries = Object.entries(value as Record<string, unknown>);
      for (const [, entry] of entries.slice(0, 50)) walk(entry, depth + 1);
      return;
    }
    // A long string is a rendering of something rather than a field of it.
    if (typeof value === 'string' && value.trim().length > 0) sawContent = true;
    if (typeof value === 'number' || typeof value === 'boolean') sawContent = true;
  };

  for (const payload of payloads) walk(payload, 0);
  return sawContainer && !sawContent;
}

/**
 * What a verdict carries about a suite that came with a pack.
 *
 * The suite check is refused for a pack's suite (`refuseForPack`): it measures
 * suites induced from a demonstration, and a pack's is bundled by its author.
 * It is not assessed here, and the warning
 * says why, rather than repeating the unassessed suite's advice to run a check
 * that will not run.
 */
export function packSuiteQuality(packName: string): SuiteQuality {
  return {
    assessed: false,
    mutantKillRate: null,
    independentKillRate: null,
    falsePositiveRate: null,
    replayStable: null,
    hiddenAnswerIsolated: null,
    deadRules: 0,
    warnings: [
      `this suite is bundled with the ${packName} pack; the generated-suite quality check does not assess it. Historical qualification applies only to its recorded code and scope, not automatically to this build`,
    ],
  };
}

/** Reject incomplete persisted assessments before treating them as measured evidence. */
function isQuality(value: unknown): value is BenchmarkQuality {
  if (!value || typeof value !== 'object') return false;
  const q = value as BenchmarkQuality;
  return (
    typeof q.benchmarkId === 'string' &&
    Number.isInteger(q.cases) &&
    q.cases >= 0 &&
    Number.isFinite(q.mutantKillRate) &&
    q.mutantKillRate >= 0 &&
    q.mutantKillRate <= 1 &&
    Number.isFinite(q.independentKillRate) &&
    q.independentKillRate >= 0 &&
    q.independentKillRate <= 1 &&
    typeof q.replayStable === 'boolean' &&
    typeof q.hiddenAnswerIsolated === 'boolean' &&
    Number.isFinite(q.wallClockMs) &&
    q.wallClockMs >= 0 &&
    Array.isArray(q.deadRules) &&
    q.deadRules.every((r) => typeof r === 'string') &&
    Array.isArray(q.nonDiscriminatingRules) &&
    q.nonDiscriminatingRules.every((r) => typeof r === 'string') &&
    Array.isArray(q.measures) &&
    q.measures.every(
      (m) =>
        m &&
        typeof m.id === 'string' &&
        ['string', 'number', 'boolean'].includes(typeof m.value) &&
        (typeof m.value !== 'number' || Number.isFinite(m.value)),
    ) &&
    [
      'false_positive_rate',
      'false_accusation',
      'mutant_kill_rate',
      'replay_stability',
      'hidden_answer_isolation',
    ].every((id) => {
      const found = q.measures.filter((m) => m.id === id);
      if (found.length !== 1) return false;
      const value = found[0]!.value;
      return id === 'replay_stability' || id === 'hidden_answer_isolation'
        ? typeof value === 'boolean'
        : typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
    }) &&
    Array.isArray(q.mutants) &&
    q.mutants.every(
      (m) =>
        m &&
        typeof m.id === 'string' &&
        ['must_be_caught', 'must_survive'].includes(m.expectation) &&
        ['rule_derived', 'environment_derived'].includes(m.independence) &&
        typeof m.caught === 'boolean' &&
        typeof m.asExpected === 'boolean' &&
        Number.isInteger(m.caughtOn) &&
        m.caughtOn >= 0 &&
        m.caughtOn <= q.cases,
    )
  );
}

/** Conservative MVP prerequisite, independent of user-adjustable candidate thresholds. */
function qualityProblems(quality: BenchmarkQuality, benchmark: Benchmark): string[] {
  const reasons: string[] = [];
  const suppliedWarnings = (quality as BenchmarkQuality & { warnings?: unknown }).warnings;
  if (
    suppliedWarnings !== undefined &&
    (!Array.isArray(suppliedWarnings) || suppliedWarnings.length > 0)
  ) {
    reasons.push('The assessment carries unresolved warnings.');
  }
  if (
    quality.benchmarkId !== benchmark.id ||
    quality.cases !== benchmark.cases.length ||
    quality.cases === 0
  ) {
    reasons.push('The assessment does not cover this complete, nonempty suite.');
  }
  const required = [
    ['false_positive_rate', 0],
    ['false_accusation', 0],
    ['mutant_kill_rate', 1],
    ['replay_stability', true],
    ['hidden_answer_isolation', true],
  ] as const;
  for (const [id, expected] of required) {
    const found = quality.measures.filter((m) => m.id === id);
    if (found.length !== 1 || found[0]!.value !== expected) {
      reasons.push(`Quality metric ${id} must be present and equal ${String(expected)}.`);
    }
  }
  if (quality.mutantKillRate !== 1) reasons.push('The mutant kill rate must equal 1.');
  if (quality.independentKillRate !== 1) reasons.push('The independent kill rate must equal 1.');
  if (!quality.replayStable) reasons.push('Replay is unstable.');
  if (!quality.hiddenAnswerIsolated) reasons.push('Hidden answers are not isolated.');
  if (quality.deadRules.length > 0) reasons.push('The suite has dead rules.');
  const defects = quality.mutants.filter((m) => m.expectation === 'must_be_caught');
  const controls = quality.mutants.filter((m) => m.expectation === 'must_survive');
  if (defects.length === 0 || !defects.some((m) => m.independence === 'environment_derived')) {
    reasons.push('The assessment needs nonempty defect controls, including independent defects.');
  }
  if (controls.length === 0) reasons.push('The assessment needs a harmless must_survive control.');
  if (defects.some((m) => !m.caught || !m.asExpected || m.caughtOn === 0))
    reasons.push('A required defect escaped the suite.');
  if (controls.some((m) => m.caught || !m.asExpected || m.caughtOn !== 0))
    reasons.push('A harmless must_survive control failed.');
  reasons.push(...suiteQualityOf(quality).warnings);
  return [...new Set(reasons)];
}

/**
 * The suite's quality check, reduced to what a verdict must carry.
 *
 * Every warning is a reason a PASS from this suite is worth less than it looks:
 * a reference implementation it fails, broken agents it lets through, verdicts
 * that change on replay, an answer the agent can see, rules nothing exercises.
 * An unassessed suite says so rather than saying nothing.
 */
export function suiteQualityOf(quality: BenchmarkQuality | undefined): SuiteQuality {
  if (!quality) {
    return {
      assessed: false,
      mutantKillRate: null,
      independentKillRate: null,
      falsePositiveRate: null,
      replayStable: null,
      hiddenAnswerIsolated: null,
      deadRules: 0,
      warnings: [
        'this suite has not been quality-checked, so nothing shows it can tell a correct agent from a broken one',
      ],
    };
  }
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  const measured = quality.measures.find((measure) => measure.id === 'false_positive_rate')?.value;
  const falsePositiveRate = typeof measured === 'number' ? measured : null;
  const warnings: string[] = [];
  if (falsePositiveRate !== null && falsePositiveRate > 0) {
    warnings.push(
      `the reference implementation fails ${percent(falsePositiveRate)} of cases, so a correct agent can be failed`,
    );
  }
  if (quality.mutantKillRate < 1) {
    warnings.push(`it caught ${percent(quality.mutantKillRate)} of deliberately broken agents`);
  }
  if (quality.independentKillRate < 1) {
    warnings.push(
      `it caught ${percent(quality.independentKillRate)} of the defects its rules never mention`,
    );
  }
  if (!quality.replayStable) warnings.push('the same agent did not get the same verdict twice');
  if (!quality.hiddenAnswerIsolated) warnings.push('an expected answer is visible to the agent');
  if (quality.deadRules.length > 0) {
    warnings.push(`${quality.deadRules.length} confirmed rule(s) are never exercised by any case`);
  }
  if (
    quality.mutants.some((m) => m.expectation === 'must_survive' && (m.caught || !m.asExpected))
  ) {
    warnings.push(
      'a harmless must_survive control failed, so this suite can fail correct behaviour',
    );
  }
  return {
    assessed: true,
    mutantKillRate: quality.mutantKillRate,
    independentKillRate: quality.independentKillRate,
    falsePositiveRate,
    replayStable: quality.replayStable,
    hiddenAnswerIsolated: quality.hiddenAnswerIsolated,
    deadRules: quality.deadRules.length,
    warnings,
  };
}
