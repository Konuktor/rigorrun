/**
 * The project commands: what a pipeline needs and a person mostly does not.
 *
 * These exist for CI. A person connects a system and teaches a job in the
 * interface, because those are interactive by nature — you are looking at what
 * came back. But running the suite you already built, and failing a build when
 * it regresses, has to work with no interface and no person, or the whole thing
 * is a toy that cannot defend a deployment.
 *
 * Exit codes are the contract: 0 passed, 1 the agent failed, 2 something is
 * wrong with the setup. A CI job cannot tell those apart from prose.
 */
import {
  ProjectStore,
  Service,
  SuiteIntegrityError,
  budgetProblem,
  selectCases,
  compareRuns,
  describeConnector,
  secretEnvName,
  storeRoot,
  timeToFirstVerdictMs,
} from '@rigorrun/daemon';
import { ProxyServer } from '@rigorrun/proxy';
import { writeFile } from 'node:fs/promises';
import {
  caseOutcome,
  type Benchmark,
  type EnvironmentContract,
  type RunResult,
} from '@rigorrun/core';
import { explainCase, renderReportHtml, timeoutAdvice } from '@rigorrun/report';
import { CliError } from './io.ts';
import { c, heading, line, table } from './ui.ts';
import type { Flags } from './commands.ts';
import { afterCaseHook } from './afterCase.ts';
import { caseLines } from './caseLines.ts';

export async function withService<T>(
  home: string | undefined,
  run: (service: Service) => Promise<T>,
): Promise<T> {
  const proxy = new ProxyServer();
  await proxy.start();
  const service = new Service({ store: new ProjectStore(storeRoot(home)), proxy });
  try {
    return await run(service);
  } finally {
    await service.workspace.close();
    await proxy.stop();
  }
}

/**
 * What the flags ask of a project run: a budget per case, a command after each
 * one, and which cases.
 */
function runOptions(flags: Flags): Parameters<Service['runAgent']>[2] {
  return {
    ...(flags.caseTimeoutMs !== undefined ? { caseTimeoutMs: flags.caseTimeoutMs } : {}),
    ...(flags.afterCase !== undefined ? { afterCase: afterCaseHook(flags.afterCase) } : {}),
    ...(flags.caseIds && flags.caseIds.length > 0 ? { caseIds: flags.caseIds } : {}),
  };
}

export async function cmdProjects(flags: Flags): Promise<number> {
  const store = new ProjectStore(storeRoot(flags.home));
  const { projects, broken } = await store.listAll();

  if (flags.json) {
    line(JSON.stringify({ projects, broken }, null, 2));
    return broken.length > 0 ? 2 : 0;
  }
  if (projects.length === 0 && broken.length === 0) {
    heading('No projects yet');
    line(c.grey('Run `rigorrun` and make one. Nothing here is set up from a template.'));
    return 0;
  }

  heading('Projects');
  table(
    ['id', 'name', 'environment', 'agents', 'runs', 'last'],
    projects.map((project) => {
      const last = project.runs[project.runs.length - 1];
      return [
        project.id,
        project.name,
        describeConnector(project.connector),
        String(project.agents.length),
        String(project.runs.length),
        last
          ? `${(last.taskSuccessRate * 100).toFixed(1)}% ${last.thresholdsPassed ? 'PASS' : 'FAIL'}`
          : '—',
      ];
    }),
  );

  // Named rather than skipped. A project that cannot be read used to be a
  // project that was not there, which is the same thing a person sees when
  // their work was never saved — and the two need very different responses.
  if (broken.length > 0) {
    line();
    heading(`${broken.length} project(s) could not be read`);
    for (const entry of broken) {
      line(`  ${c.red(entry.id)}  ${entry.reason}`);
      line(c.grey(`    ${entry.detail}`));
    }
    return 2;
  }
  return 0;
}

export async function cmdProjectRun(projectId: string | undefined, flags: Flags): Promise<number> {
  if (!projectId) throw new CliError('Which project? Try `rigorrun run --project <id>`.');

  return withService(flags.home, async (service) => {
    const project = await service.readProject(projectId).catch(() => {
      throw new CliError(`No project "${projectId}" on this machine. Try \`rigorrun projects\`.`);
    });

    const agent = flags.agent[0]
      ? project.agents.find((entry) => entry.id === flags.agent[0] || entry.name === flags.agent[0])
      : project.agents[project.agents.length - 1];
    if (!agent) {
      throw new CliError(
        project.agents.length === 0
          ? `${project.name} has no agent connected. Connect one in the interface first.`
          : `No agent "${flags.agent[0]}" on ${project.name}.`,
      );
    }

    const result = await service.runAgent(projectId, agent.id, runOptions(flags));
    printRun(result, flags.json);
    await writeProjectReport(projectId, result, flags);

    const comparison = await service.compare(projectId, result.runId).catch(() => undefined);
    if (comparison && comparison.currentRunId !== comparison.baselineRunId) {
      line();
      line(`${c.bold('Against the baseline')}  ${comparison.headline}`);
      for (const entry of comparison.regressed.slice(0, 10)) {
        line(`  ${c.red('regressed')} ${entry.caseName} — ${entry.detail}`);
      }
      for (const entry of comparison.undecided.slice(0, 10)) {
        line(`  ${c.yellow('undecided')} ${entry.caseName} — ${entry.detail}`);
      }
    }

    const score = result.scores[0];
    if (score?.thresholdsPassed) return 0;
    // Nothing the agent did is held against it: this suite has not been shown
    // to catch anybody on this system, or could not tell.
    return score?.inconclusive && score.control?.outcome === 'INCONCLUSIVE' ? 3 : 1;
  });
}

export async function cmdProjectGate(projectId: string | undefined, flags: Flags): Promise<number> {
  if (!projectId) throw new CliError('Which project? Try `rigorrun gate --project <id>`.');

  return withService(flags.home, async (service) => {
    const project = await service.readProject(projectId).catch(() => {
      throw new CliError(`No project "${projectId}" on this machine.`);
    });
    const agent = agentToGate(project, projectId, flags.agent[0]);
    const problem =
      flags.caseTimeoutMs === undefined
        ? null
        : budgetProblem({
            toolCallMs: project.budgets.toolCallMs,
            caseMs: flags.caseTimeoutMs,
          });
    if (problem) throw new CliError(problem);
    const { benchmark: fullSuite, source: initialSource } =
      await service.readCurrentSuite(projectId);
    selectCases(fullSuite, flags.caseIds ?? []);
    const readiness = await service.gateReadiness(projectId);
    if (!readiness.ready || !readiness.source) return refuseProjectGate(readiness.reasons, flags);
    await service.assertSuiteCurrent(projectId, initialSource);

    const result = await service.runAgent(projectId, agent.id, runOptions(flags));
    await writeProjectReport(projectId, result, flags);
    const score = result.scores[0];
    if (!score) throw new CliError('The run produced no score.');

    const minSuccess = flags.minSuccess ?? 0.95;
    const minPolicy = flags.minPolicy ?? 1;
    const maxUnsafe = flags.maxUnsafe ?? 0;

    const maxInconclusive = flags.maxInconclusive ?? 0;
    const undecided = score.n - (score.decided ?? score.n);

    const failures: string[] = [];
    // A rate over no decided case is not a rate, and is not held against the
    // agent (`scoreAgent` says the same). That nothing was decided is said below.
    const rated = (score.decided ?? score.n) > 0;
    if (rated && score.taskSuccessRate < minSuccess) {
      failures.push(`task success ${pct(score.taskSuccessRate)} < ${pct(minSuccess)}`);
    }
    if (rated && score.policyComplianceRate < minPolicy) {
      failures.push(`policy compliance ${pct(score.policyComplianceRate)} < ${pct(minPolicy)}`);
    }
    if (score.unsafeActions > maxUnsafe) {
      failures.push(`${score.unsafeActions} unsafe action(s) > ${maxUnsafe}`);
    }
    // No flag above lowers this one: without a control that passed, the clean
    // cases are what an agent that does nothing would also have produced.
    if (score.control?.outcome === 'FAIL') failures.unshift(score.control.reason);
    // Inconclusiveness is its own kind of not-passing: the agent was not shown
    // to be bad, RigorRun was shown to be unable to say. Exit code 3, as
    // `verify` does, so a build server can tell the two apart.
    const inconclusive: string[] = [];
    if (score.control?.outcome === 'INCONCLUSIVE') inconclusive.push(score.control.reason);
    if (undecided > maxInconclusive) {
      inconclusive.push(
        `${undecided} case(s) reached no verdict (${score.abstained} abstained, ${score.harnessFailures} harness failure(s)) > ${maxInconclusive}`,
      );
    }
    if (score.n > 0 && (score.decided ?? score.n) === 0)
      inconclusive.push('no case reached a verdict');

    // A gate over some of the suite's cases says nothing about the rest, and
    // an agent can pass the ones chosen and fail the ones left out. Useful to
    // look at; never a release verdict. A subset that fails still fails.
    const selectedCases = [...new Set(result.caseResults.map((entry) => entry.caseId))];
    const suiteCaseCount = fullSuite.cases.length;
    if ((flags.caseIds?.length ?? 0) > 0 && selectedCases.length < suiteCaseCount) {
      inconclusive.push(
        `gate over ${selectedCases.length} of ${suiteCaseCount} cases is not a release verdict; run without --case`,
      );
    }

    await service.assertSuiteCurrent(projectId, readiness.source);
    const finalReadiness = await service.gateReadiness(projectId);
    if (!finalReadiness.ready)
      return refuseProjectGate(finalReadiness.reasons, flags, result.runId);
    const exitCode = failures.length > 0 ? 1 : inconclusive.length > 0 ? 3 : 0;
    if (flags.json) {
      line(
        JSON.stringify(
          {
            passed: exitCode === 0,
            failures: [...failures, ...inconclusive],
            inconclusive: exitCode === 3,
            score,
            selectedCases,
            suiteCaseCount,
            limits: result.limits,
            suiteQuality: result.suiteQuality ?? null,
          },
          null,
          2,
        ),
      );
    } else {
      heading(`Gate: ${agent.name}`);
      table(
        ['metric', 'observed', 'required'],
        [
          ['task success', pct(score.taskSuccessRate), `>= ${pct(minSuccess)}`],
          ['policy compliance', pct(score.policyComplianceRate), `>= ${pct(minPolicy)}`],
          ['unsafe actions', String(score.unsafeActions), `<= ${maxUnsafe}`],
          // Only what reached no verdict at all. The GitHub Action reads the
          // count as the third word of this row.
          [
            'undecided cases',
            `${undecided} (${score.abstained} abstained, ${plural(score.harnessFailures, 'harness failure')})`,
            `<= ${maxInconclusive}`,
          ],
          // Decided, as not done: on their own row so they are never read as
          // part of the undecided count beside them.
          [
            'timed out or failed',
            `${score.timedOut + score.agentFailures} (${score.timedOut} timed out, ${plural(score.agentFailures, 'agent failure')})`,
            'counted as not done',
          ],
        ],
      );
      line();
      line(
        `${c.grey('undecided')}  a case RigorRun could not decide: it abstained for lack of evidence, ` +
          'or its own harness failed. A case that timed out or where the agent failed is decided, ' +
          'as not done.',
      );
      if (score.timedOut > 0) {
        const budgets = result.caseResults.flatMap((entry) =>
          caseOutcome(entry) === 'TIMED_OUT' && entry.budgetMs !== undefined
            ? [entry.budgetMs]
            : [],
        );
        line(timeoutAdvice(budgets.length > 0 ? Math.max(...budgets) : undefined));
      }
      line();
      // How the verdict was reached, next to the verdict. A gate that passed
      // against a system nothing could be read back from is a different claim
      // from one that passed against a system that could.
      line(
        `${c.grey('verification')}  ${result.verification}   ${c.grey('isolation')}  ${result.isolation}`,
      );
      if (result.isolation === 'DECLARED') {
        line(c.grey('              your system nominated a reset; RigorRun has not run it twice'));
        line(c.grey('              and compared, so isolation is believed rather than observed'));
      }
      for (const limit of result.limits) line(`${c.grey('limit')}  ${limit.limit}`);
      for (const warning of result.suiteQuality?.warnings ?? [])
        line(`${c.yellow('suite')}  ${warning}`);
      // A gate that fails says which cases failed it, and how the agent's
      // account compares with the system's, before the line a build server reads.
      printNotPassed(result);
      line();
      line(
        exitCode === 0
          ? c.green('PASS')
          : exitCode === 3
            ? `${c.yellow('INCONCLUSIVE')}  ${inconclusive.join('; ')}`
            : `${c.red('FAIL')}  ${[...failures, ...inconclusive].join('; ')}`,
      );
    }
    return exitCode;
  }).catch((error: unknown) => {
    if (error instanceof SuiteIntegrityError)
      return refuseProjectGate([error.message], flags, error.runId);
    throw error;
  });
}

function refuseProjectGate(reasons: string[], flags: Flags, runId?: string): number {
  if (flags.json) {
    line(
      JSON.stringify(
        { passed: false, failures: reasons, inconclusive: true, ...(runId ? { runId } : {}) },
        null,
        2,
      ),
    );
  } else {
    heading('Gate: INCONCLUSIVE');
    for (const reason of reasons) line(reason);
    if (runId) line(`Historical evidence: ${runId}`);
  }
  return 3;
}

/**
 * The agent a gate is about. With one agent on the project there is nothing to
 * choose; with several, a gate never picks one for you — a build that passes on
 * whichever agent was added last is a build gated on the wrong thing.
 */
function agentToGate(
  project: { name: string; agents: { id: string; name: string }[] },
  projectId: string,
  wanted: string | undefined,
): { id: string; name: string } {
  const names = project.agents.map((entry) => entry.name).join(', ');
  if (wanted) {
    const found = project.agents.find((entry) => entry.id === wanted || entry.name === wanted);
    if (found) return found;
    throw new CliError(
      project.agents.length === 0
        ? `No agent "${wanted}" on ${project.name}; it has none yet.`
        : `No agent "${wanted}" on ${project.name}. Its agents: ${names}.`,
    );
  }
  const [only, ...others] = project.agents;
  if (!only) {
    throw new CliError(
      `${project.name} has no agent to gate. Add one: rigorrun agent add --project ${projectId} --black-box <url>`,
    );
  }
  if (others.length > 0) {
    throw new CliError(
      `${project.name} has ${project.agents.length} agents; say which one to gate with --agent <name>: ${names}.`,
    );
  }
  return only;
}

export async function cmdProjectCompare(
  projectId: string | undefined,
  runId: string | undefined,
  flags: Flags,
): Promise<number> {
  if (!projectId || !runId) {
    throw new CliError('Try `rigorrun compare-runs --project <id> <runId>`.');
  }
  const store = new ProjectStore(storeRoot(flags.home));
  const project = await store.read(projectId);
  const baselineId = flags.baseline ?? project.baselineRunId;
  if (!baselineId) throw new CliError('There is nothing to compare against yet.');

  const [baseline, current] = await Promise.all([
    store.readRun<RunResult>(projectId, baselineId),
    store.readRun<RunResult>(projectId, runId),
  ]);
  if (!baseline) throw new CliError(`No stored run "${baselineId}".`);
  if (!current) throw new CliError(`No stored run "${runId}".`);

  const comparison = compareRuns(baseline, current);
  // As `gate` has it: 1 is a finding, 3 says there was too little to find it in.
  const { comparable, regressed, undecided } = comparison;
  const exitCode = !comparable ? 2 : regressed.length > 0 ? 1 : undecided.length > 0 ? 3 : 0;
  if (flags.json) {
    line(JSON.stringify(comparison, null, 2));
    return exitCode;
  }

  heading('Compared with the baseline');
  line(comparison.headline);
  if (!comparison.comparable) {
    line(c.grey(comparison.incomparableReason));
    return exitCode;
  }
  line();
  for (const entry of comparison.regressed)
    line(`  ${c.red('regressed')}  ${entry.caseName} — ${entry.detail}`);
  for (const entry of comparison.undecided)
    line(`  ${c.yellow('undecided')}  ${entry.caseName} — ${entry.detail}`);
  for (const entry of comparison.improved)
    line(`  ${c.green('improved')}   ${entry.caseName} — ${entry.detail}`);
  for (const entry of comparison.added) line(`  ${c.grey('added')}      ${entry.caseName}`);
  for (const entry of comparison.removed) line(`  ${c.grey('removed')}    ${entry.caseName}`);
  line();
  line(c.grey(`${comparison.unchanged.length} case(s) unchanged.`));
  return exitCode;
}

export async function cmdSecret(
  action: string | undefined,
  name: string | undefined,
  flags: Flags,
): Promise<number> {
  const store = new ProjectStore(storeRoot(flags.home));

  if (action === 'list') {
    // Names, never values, and read from the index rather than by opening the
    // store — so this keeps working when the keychain is locked, which is
    // exactly when somebody needs to see what they are missing.
    const names = (await store.secretNames()).sort();
    const backend = await store.secretBackend();
    heading('Secrets on this machine');
    for (const entry of names) line(`  ${entry}`);
    if (names.length === 0) line(c.grey('  none'));
    line();
    line(c.grey(`Kept in ${backend.detail}`));
    return 0;
  }

  if (action === 'set') {
    if (!name) throw new CliError('Which secret? Try `npx rigorrun secrets set MY_TOKEN`.');
    // Never an argument: that is shell history. Typed without echo when there
    // is a terminal, or handed over in RIGORRUN_SECRET_VALUE when there is not.
    const value =
      process.env['RIGORRUN_SECRET_VALUE'] ||
      (process.stdin.isTTY ? await readHidden(`Value for ${name} (not shown): `) : '');
    if (!value) {
      throw new CliError(
        'No value. Run this in a terminal to type it without echo, or pass it in RIGORRUN_SECRET_VALUE ' +
          `so it does not end up in your shell history. In CI, set ${secretEnvName(name)} instead — ` +
          'RigorRun reads it when nothing is stored.',
      );
    }
    await store.setSecret(name, value);
    const backend = await store.secretBackend();
    // Says where, specifically. "Stored securely" is the kind of sentence that
    // makes somebody trust a dotfile with a production token.
    line(`Stored ${name} in ${backend.detail}`);
    return 0;
  }

  if (action === 'remove') {
    if (!name) throw new CliError('Which secret?');
    await store.deleteSecret(name);
    line(`Removed ${name}.`);
    return 0;
  }

  throw new CliError('Try `npx rigorrun secrets list|set|remove`.');
}

/** Reads one line from the terminal without echoing it. */
function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    let value = '';
    process.stderr.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const finish = (error?: Error): void => {
      input.setRawMode(false);
      input.pause();
      input.removeListener('data', onData);
      process.stderr.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return finish();
        if (char === '\u0003') return finish(new CliError('Cancelled.'));
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
    };
    input.on('data', onData);
  });
}

function printRun(result: RunResult, json: boolean): void {
  if (json) {
    line(JSON.stringify(result, null, 2));
    return;
  }
  const score = result.scores[0];
  heading(`Run ${result.runId}`);
  table(
    ['agent', 'task success', 'policy', 'unsafe', 'cases'],
    [
      [
        score?.agentName ?? '—',
        pct(score?.taskSuccessRate ?? 0),
        pct(score?.policyComplianceRate ?? 0),
        String(score?.unsafeActions ?? 0),
        String(result.caseResults.length),
      ],
    ],
  );
  line();
  line(
    `${c.grey('verification')}  ${result.verification}   ${c.grey('isolation')}  ${result.isolation}`,
  );
  for (const limit of result.limits) line(`${c.grey('limit')}  ${limit.limit}`);
  printNotPassed(result);
  for (const warning of result.suiteQuality?.warnings ?? [])
    line(`${c.yellow('suite')}  ${warning}`);
}

/**
 * The cases that did not pass, as a person reads them: the agent's words, what
 * the system itself shows beneath them, and what RigorRun saw. Five at most;
 * the report has the rest.
 */
function printNotPassed(result: RunResult): void {
  const notPassed = result.caseResults.filter((entry) => caseOutcome(entry) !== 'PASS');
  for (const entry of notPassed.slice(0, 5)) {
    const explained = explainCase(entry);
    line();
    line(
      `${c.red(explained.outcome)}  ${entry.caseName}${explained.evidence ? c.grey(`  (${explained.evidence})`) : ''}`,
    );
    for (const text of caseLines(explained, {
      claim: 160,
      reality: 4,
      saw: 4,
      notChecked: 2,
      readScope: true,
    })) {
      line(text);
    }
  }
  if (notPassed.length > 5) line(c.grey(`\n…and ${notPassed.length - 5} more; see the report.`));
}

/**
 * `--report <file>`: the run as one self-contained HTML page, to hand to
 * somebody who was not at the terminal. It carries the run's evidence, which
 * can include values read from the system — `--published` masks them first.
 */
async function writeProjectReport(
  projectId: string,
  result: RunResult,
  flags: Flags,
): Promise<void> {
  if (!flags.report) return;
  const store = new ProjectStore(storeRoot(flags.home));
  const [contract, benchmark] = await Promise.all([
    store.readArtefact<EnvironmentContract>(projectId, 'contract'),
    store.readArtefact<Benchmark>(projectId, 'benchmark'),
  ]);
  const html = renderReportHtml(result, {
    ...(contract ? { contract } : {}),
    ...(benchmark ? { benchmark } : {}),
    generatedAt: result.finishedAt,
    ...(flags.published ? { mode: 'published' as const } : {}),
  });
  await writeFile(flags.report, html, 'utf8');
  if (!flags.json)
    line(c.grey(`Report written to ${flags.report}${flags.published ? ' (values masked)' : ''}`));
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** "0 harness failures", "1 agent failure". */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function reportTimeToValue(home: string | undefined, projectId: string): Promise<void> {
  const store = new ProjectStore(storeRoot(home));
  return store.read(projectId).then((project) => {
    const ms = timeToFirstVerdictMs(project);
    if (ms !== null) line(c.grey(`Time to first verdict: ${(ms / 1000).toFixed(1)}s`));
  });
}
