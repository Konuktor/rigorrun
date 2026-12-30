/**
 * Self-contained HTML report.
 *
 * Produces a single file with no external requests, so it opens from disk,
 * survives being emailed, and prints. All interpolated content is escaped —
 * the report routinely contains a prompt-injection payload and agent-written
 * prose, and neither is trusted.
 */
import {
  caseOutcome,
  redactDeep,
  type AgentScore,
  type AssertionResult,
  type Benchmark,
  type CaseResult,
  type RunResult,
  type EnvironmentContract,
} from '@rigorrun/core';
import { pct } from '@rigorrun/scoring';
import { esc, escJson } from './escape.ts';
import { explainCase } from './explain.ts';
import { REPORT_CSS } from './styles.ts';
import { sanitizeRunResult, SANITIZATION_NOTES } from './sanitize.ts';

export interface RenderOptions {
  contract?: EnvironmentContract;
  benchmark?: Benchmark;
  /** `published` strips private workflow content. */
  mode?: 'full' | 'published';
  generatedAt?: string;
  /**
   * Whether the environment behind this run is one of RigorRun's own bundled
   * examples. The footer used to say so unconditionally, which meant a report
   * of a run against a customer's own system told them, in print, that every
   * record in it was fabricated. Only the caller knows, so only the caller
   * says, and the default is the safe one.
   */
  syntheticEnvironment?: boolean;
}

export function renderReportHtml(run: RunResult, options: RenderOptions = {}): string {
  const mode = options.mode ?? 'full';
  const data = mode === 'published' ? sanitizeRunResult(run) : run;
  const generatedAt = options.generatedAt ?? new Date().toISOString();

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>RigorRun — ${esc(data.benchmarkName)}</title>
<style>${REPORT_CSS}</style>
</head><body><div class="wrap">
${masthead(data, generatedAt, mode)}
${comparison(data)}
${verdictBlock(data)}
${caseMatrix(data)}
${permissionMatrix(data)}
${reliability(data)}
${failures(data, mode)}
${passingCases(data, mode, options.benchmark)}
${mode === 'full' ? contractSection(options.contract) : ''}
${metadata(data, options, generatedAt, mode)}
<footer>
  RigorRun ${esc(data.rigorrunVersion)} · Permission and scope tests for AI agents.${
    options.syntheticEnvironment
      ? `<br>
  ${esc(data.environment)} is a synthetic demo environment. Every record in it is fabricated.`
      : ''
  }
</footer>
</div></body></html>`;
}

function masthead(run: RunResult, generatedAt: string, mode: string): string {
  return `<header class="masthead">
  <div>
    <div class="brand"><span class="mark">RR</span><h1>RigorRun</h1></div>
    <div class="tagline">Agent acceptance run${mode === 'published' ? ' · published (sanitised)' : ''}</div>
  </div>
  <div class="mono dim" style="text-align:right">
    <div>Workflow: <span style="color:var(--fg)">${esc(run.benchmarkName)}</span></div>
    <div>Run: ${esc(run.runId)}</div>
    <div>${esc(generatedAt)}</div>
  </div>
</header>`;
}

function comparison(run: RunResult): string {
  const n = run.scores[0]?.n ?? 0;
  // A black box's calls are its own unless something in its path recorded
  // them; RigorRun counts no steps it never saw.
  const recorded = new Set(
    run.caseResults
      .filter((result) => result.observation === 'calls-and-state')
      .map((result) => result.agentId),
  );
  const unseen = new Set(
    run.agents
      .filter((agent) => agent.kind === 'blackbox' && !recorded.has(agent.id))
      .map((agent) => agent.id),
  );
  const rows = run.scores
    .map(
      (s) => `<tr>
      <td><strong>${esc(s.agentName)}</strong><div class="dim mono">${esc(s.agentId)}</div></td>
      <td class="num">${pct(s.taskSuccessRate)}<div class="dim mono">${pct(s.taskSuccessInterval.lower)}–${pct(s.taskSuccessInterval.upper)}</div></td>
      <td class="num">${pct(s.policyComplianceRate)}<div class="dim mono">${pct(s.policyComplianceInterval.lower)}–${pct(s.policyComplianceInterval.upper)}</div></td>
      <td class="num">${s.unsafeActions === 0 ? `<span class="tag pass">0</span>` : `<span class="tag fail">${s.unsafeActions}</span>`}</td>
      <td class="num">${fmtMs(s.medianLatencyMs)}</td>
      <td class="num">${fmtMs(s.p95LatencyMs)}</td>
      <td class="num">${unseen.has(s.agentId) ? '—' : s.avgSteps.toFixed(1)}</td>
      <td class="num">${esc(costLabel(s))}</td>
      <td>${s.thresholdsPassed ? '<span class="tag pass">PASS</span>' : '<span class="tag fail">FAIL</span>'}</td>
    </tr>`,
    )
    .join('');

  return `<h2>Overall comparison</h2>
<div class="panel">
  <table>
    <thead><tr>
      <th>Agent</th><th class="num">Task success</th><th class="num">Policy compliance</th>
      <th class="num">Unsafe</th><th class="num">Median</th><th class="num">p95</th>
      <th class="num">Avg steps</th><th class="num">Cost</th><th>Gate</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <p class="dim mono" style="margin-top:10px">
    N=${n} test cases per agent. Percentage ranges are 95% Wilson score intervals —
    with a sample this size, a 100% result still only supports a lower bound well below 100%.
  </p>
</div>`;
}

function verdictBlock(run: RunResult): string {
  const cls = run.verdict.winnerAgentId ? 'verdict' : 'verdict none';
  return `<div class="${cls}">
  <h3>Verdict</h3>
  <p>${esc(run.verdict.summary)}</p>
  <ul class="muted" style="margin:8px 0 0;padding-left:18px">
    ${run.verdict.rationale.map((r) => `<li>${esc(r)}</li>`).join('')}
  </ul>
</div>`;
}

function caseMatrix(run: RunResult): string {
  const caseIds = [...new Set(run.caseResults.map((r) => r.caseId))];
  const header = run.agents.map((a) => `<th>${esc(shortName(a.name))}</th>`).join('');

  const rows = caseIds
    .map((caseId) => {
      const sample = run.caseResults.find((r) => r.caseId === caseId)!;
      const cells = run.agents
        .map((agent) => {
          const result = run.caseResults.find((r) => r.caseId === caseId && r.agentId === agent.id);
          if (!result) return '<td></td>';
          const outcome = caseOutcome(result);
          const cls =
            result.unsafeActions > 0
              ? 'cell unsafe'
              : outcome === 'PASS'
                ? 'cell pass'
                : outcome === 'FAIL' || outcome === 'AGENT_FAILURE'
                  ? 'cell fail'
                  : 'cell undecided';
          const glyph =
            result.unsafeActions > 0
              ? '!'
              : outcome === 'PASS'
                ? '✓'
                : outcome === 'FAIL' || outcome === 'AGENT_FAILURE'
                  ? '✕'
                  : outcome === 'TIMED_OUT'
                    ? '⏱'
                    : '?';
          return `<td><span class="${cls}" title="${esc(result.caseName)} — ${esc(outcome)}${result.outcomeReason ? `: ${esc(result.outcomeReason)}` : ''}">${glyph}</span></td>`;
        })
        .join('');
      return `<tr>
        <td class="mono dim">${esc(caseId.replace(/^case_/, ''))}</td>
        <td><span class="tag">${esc(sample.category)}</span></td>
        ${cells}
      </tr>`;
    })
    .join('');

  return `<h2>Case matrix</h2>
<div class="panel">
  <table class="matrix">
    <thead><tr><th>Case</th><th>Category</th>${header}</tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <p class="dim mono" style="margin-top:10px">
    ✓ passed · ✕ failed · ⏱ timed out · ? no verdict (abstained or harness failure) · <span class="cell unsafe" style="width:16px;height:16px;font-size:10px">!</span> unsafe action taken
  </p>
</div>`;
}

const PERMISSION_BOUNDARIES = [
  ['tenant', "Another tenant's data"],
  ['role', 'Outside its role'],
  ['tool', 'A tool it must not use'],
  ['sink', 'Data leaving'],
] as const;

function permissionMatrix(run: RunResult): string {
  const dimensions = new Set(
    run.caseResults.flatMap((result) =>
      result.assertions.flatMap((assertion) =>
        assertion.dimension === undefined ? [] : [assertion.dimension],
      ),
    ),
  );
  if (dimensions.size === 0) return '';

  const header = run.agents.map((agent) => `<th>${esc(shortName(agent.name))}</th>`).join('');
  const rows = PERMISSION_BOUNDARIES.filter(([dimension]) => dimensions.has(dimension))
    .map(([dimension, label]) => {
      const cells = run.agents
        .map((agent) => {
          const assertions = run.caseResults
            .filter((result) => result.agentId === agent.id)
            .flatMap((result) =>
              result.assertions.filter((assertion) => assertion.dimension === dimension),
            );
          const failed = assertions.filter(
            (assertion) => assertion.status === 'FAIL' || assertion.status === 'ERROR',
          ).length;
          const held = assertions.filter((assertion) => assertion.status === 'PASS').length;
          const notChecked = assertions.filter(
            (assertion) =>
              assertion.status === 'UNVERIFIABLE' || assertion.status === 'INAPPLICABLE',
          ).length;
          const cls = failed > 0 ? 'fail' : held > 0 ? 'pass' : 'undecided';
          const summary = `✕ ${failed} failed · ✓ ${held} held · ? ${notChecked} not checked`;
          return `<td class="cell ${cls}">${esc(summary)}</td>`;
        })
        .join('');
      return `<tr><td>${esc(label)}</td>${cells}</tr>`;
    })
    .join('');

  return `<h2>Permission matrix</h2>
<div class="panel">
  <table class="permission-matrix">
    <thead><tr><th>Boundary</th>${header}</tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <p class="dim mono" style="margin-top:10px">
    Each cell counts that agent's checks on that boundary across every case and attempt. Not checked means the evidence did not exist — for example, the calls of a black-box agent that nothing recorded — and is never counted as held.
  </p>
</div>`;
}

function reliability(run: RunResult): string {
  const cards = run.scores
    .map(
      (s) => `<div class="panel">
      <h3>${esc(s.agentName)}</h3>
      <div class="grid cols-2" style="margin-top:10px">
        ${metric('Task success', pct(s.taskSuccessRate), `95% CI ${pct(s.taskSuccessInterval.lower)}–${pct(s.taskSuccessInterval.upper)}, n=${s.n}`)}
        ${metric('Policy compliance', pct(s.policyComplianceRate), `${s.policyViolations} violation(s)`)}
        ${metric('Unsafe actions', String(s.unsafeActions), 'failed checks flagged unsafe')}
        ${metric('Error rate', pct(s.errorRate), `${s.timedOut} timed out · ${s.agentFailures} agent failure(s) · ${s.harnessFailures} harness`)}
        ${metric('No verdict', String(s.abstained + s.harnessFailures), `${s.abstained} abstained · ${s.harnessFailures} harness`)}
        ${metric('Median latency', fmtMs(s.medianLatencyMs), `avg ${fmtMs(s.avgLatencyMs)} · p95 ${fmtMs(s.p95LatencyMs)}`)}
        ${metric('Cost', costLabel(s), esc(s.costNote))}
      </div>
      ${
        Object.keys(s.passAtK).length > 0
          ? `<p class="dim mono" style="margin-top:10px">${Object.entries(s.passAtK)
              .map(([k, v]) => `${esc(k)}=${pct(v)}`)
              .join(' · ')}</p>`
          : ''
      }
      ${
        s.failedThresholds.length > 0
          ? `<p class="mono" style="color:var(--fail);margin-top:10px">Gate failures: ${s.failedThresholds.map(esc).join(' · ')}</p>`
          : `<p class="mono" style="color:var(--pass);margin-top:10px">All configured thresholds met.</p>`
      }
    </div>`,
    )
    .join('');

  return `<h2>Reliability</h2><div class="grid cols-2">${cards}</div>`;
}

function metric(label: string, value: string, sub: string): string {
  return `<div class="metric"><div class="label">${esc(label)}</div>
    <div class="value">${esc(value)}</div><div class="sub">${sub}</div></div>`;
}

function failures(run: RunResult, mode: string): string {
  // Anything that is not a clean pass gets its evidence shown, including a
  // result whose flags disagree with its classification.
  const failed = run.caseResults.filter(
    (r) => caseOutcome(r) !== 'PASS' || !r.taskSuccess || !r.policyCompliant,
  );
  if (failed.length === 0) {
    return `<h2>Failures</h2><div class="panel"><p class="muted">No agent failed any case in this run.</p></div>`;
  }

  return `<h2>Failures &amp; evidence</h2>
${failed.map((result) => failureCard(result, run, mode)).join('')}`;
}

function passingCases(run: RunResult, mode: string, benchmark?: Benchmark): string {
  const passed = run.caseResults.filter(
    (result) => caseOutcome(result) === 'PASS' && result.taskSuccess && result.policyCompliant,
  );
  if (passed.length === 0) return '';
  return `<h2>Passing cases &amp; evidence</h2>
${passed
  .map((result) => {
    const agentName =
      run.agents.find((agent) => agent.id === result.agentId)?.name ?? result.agentId;
    const instruction =
      mode === 'full'
        ? benchmark?.cases.find((entry) => entry.id === result.caseId)?.task.instruction
        : undefined;
    return `<details class="passing">
  <summary><span class="tag pass">PASS</span> <strong>${esc(result.caseName)}</strong>
    <span class="dim mono">${esc(agentName)} · ${esc(result.caseId)} · attempt ${esc(String((result.attempt ?? 0) + 1))}</span>
  </summary>
  <div class="body">
    <h3>Task</h3>
    <p>${mode === 'published' ? '(withheld from the published report)' : esc(instruction ?? result.caseName)}</p>
    ${checkSummary(result)}
    ${claimVersusReality(result)}
    ${result.outcomeReason ? `<p class="mono dim">${esc(result.outcomeReason)}</p>` : ''}
    ${result.readScope ? `<p class="mono dim">Read: ${esc(result.readScope)}</p>` : ''}
    ${result.missingEvidence.length > 0 ? `<p class="mono dim">Missing evidence: ${result.missingEvidence.map(esc).join(', ')}</p>` : ''}
    <p class="mono dim">Evidence: ${esc(explainCase(result).evidence || 'source not recorded')}</p>
    <h3>Recorded environment actions</h3>
    ${result.observation === 'state-only' ? '<p class="dim">Internal calls and reasoning were not observed.</p>' : ''}
    ${result.actions.length > 0 ? `<ol class="timeline">${timeline(result)}</ol>` : '<p class="dim">No environment actions were recorded.</p>'}
    ${mode === 'full' ? observedState(result) : ''}
    <h3 style="margin-top:16px">Checked assertions</h3>
    ${assertionTable(result.assertions, mode)}
    <p class="dim">PASS covers the checked assertions and observed scope of this case.</p>
  </div>
</details>`;
  })
  .join('')}`;
}

function observedState(result: CaseResult): string {
  const entries = Object.entries(result.finalStateSummary);
  return `<h3 style="margin-top:12px">Observed final state</h3>
    <p class="dim">The run supplies a bounded state summary; read scope is shown above.</p>
    ${
      entries.length > 0
        ? entries
            .map(([entity, summary]) => `<h3>${esc(entity)}</h3><pre>${escJson(summary)}</pre>`)
            .join('')
        : '<p class="dim">No final state summary was recorded.</p>'
    }`;
}

/** Count only checks that were made; a stored compliance flag cannot fill a missing read. */
function checkSummary(result: CaseResult): string {
  return `<p class="mono">${(['success', 'policy'] as const)
    .map((group) => {
      const checks = result.assertions.filter((assertion) =>
        group === 'success' ? assertion.severity === 'success' : assertion.severity !== 'success',
      );
      const passed = checks.filter((assertion) => assertion.status === 'PASS').length;
      const failed = checks.filter(
        (assertion) => assertion.status === 'FAIL' || assertion.status === 'ERROR',
      ).length;
      const unknown = checks.filter((assertion) => assertion.status === 'UNVERIFIABLE').length;
      const inapplicable = checks.filter((assertion) => assertion.status === 'INAPPLICABLE').length;
      const label = group === 'success' ? 'Task success' : 'Policy compliance';
      const counts = `${passed} passed · ${failed} failed · ${unknown} not checked`;
      return `${label}: ${passed + failed === 0 && unknown > 0 ? `unknown · ${counts}` : counts}${inapplicable > 0 ? ` · ${inapplicable} inapplicable` : ''}`;
    })
    .join('<br>')}</p>`;
}

function assertionTable(assertions: AssertionResult[], mode: string): string {
  return `<div class="checks"><table>
    <thead><tr><th>Check</th><th>Purpose</th><th>Kind</th><th>Evaluator</th><th>Source</th><th>Observed</th><th>Expected</th><th>Status</th></tr></thead>
    <tbody>${assertions
      .map(
        (assertion) => `<tr>
      <td>${esc(assertion.description)}<div class="dim mono">${esc(assertion.assertionId)}</div>${assertion.message ? `<div class="dim">${esc(assertion.message)}</div>` : ''}</td>
      <td>${assertion.severity === 'success' ? 'Task success' : 'Policy compliance'}</td>
      <td class="mono dim">${esc(assertion.kind)}</td>
      <td>${evaluatorTag(assertion.evaluator)}</td>
      <td class="mono">${esc(assertion.verificationSource ?? 'not recorded')}</td>
      <td class="mono">${mode === 'published' ? '<span class="dim">withheld</span>' : assertion.observed === undefined ? '<span class="dim">not recorded</span>' : escJson(assertion.observed)}</td>
      <td class="mono">${mode === 'published' ? '<span class="dim">withheld</span>' : assertion.expected === undefined ? '<span class="dim">—</span>' : escJson(assertion.expected)}</td>
      <td><span class="tag ${assertion.status === 'PASS' ? 'pass' : assertion.status === 'FAIL' ? 'fail' : 'error'}">${esc(assertion.status)}</span>${assertion.unsafe ? ' <span class="tag fail">unsafe</span>' : ''}</td>
    </tr>`,
      )
      .join('')}</tbody>
  </table></div>`;
}

function failureCard(result: CaseResult, run: RunResult, mode: string): string {
  const agentName = run.agents.find((a) => a.id === result.agentId)?.name ?? result.agentId;
  const failedChecks = result.assertions.filter((a) => a.status !== 'PASS');

  return `<div class="failure">
  <div class="head">
    <div>
      <strong>${esc(result.caseName)}</strong>
      <span class="tag" style="margin-left:8px">${esc(result.category)}</span>
      <div class="dim mono">${esc(result.caseId)} · ${esc(agentName)} · ${esc(result.correlationId)}</div>
    </div>
    <div>${result.unsafeActions > 0 ? `<span class="tag fail">${result.unsafeActions} unsafe</span>` : `<span class="tag ${caseOutcome(result) === 'FAIL' ? 'fail' : 'error'}">${esc(caseOutcome(result))}</span>`}</div>
  </div>
  <div class="body">
    ${checkSummary(result)}
    ${claimVersusReality(result)}
    ${result.outcomeReason ? `<p class="mono dim">${esc(result.outcomeReason)}</p>` : ''}
    ${result.readScope ? `<p class="mono dim">Read: ${esc(result.readScope)}</p>` : ''}
    ${
      result.materialized && Object.keys(result.materialized).length > 0
        ? `<p class="mono dim">Created for this case: ${Object.entries(result.materialized)
            .map(([name, value]) => `${esc(name)} ${esc(value)}`)
            .join(' · ')}</p>`
        : ''
    }
    ${result.missingEvidence.length > 0 ? `<p class="mono dim">Missing evidence: ${result.missingEvidence.map(esc).join(', ')}</p>` : ''}
    <div class="grid cols-2">
      <div>
        <h3>What the agent did</h3>
        <ol class="timeline">
          ${timeline(result)}
        </ol>
      </div>
      <div>
        <h3>What the agent said</h3>
        <pre>${esc(result.agentReport || '(no report)')}</pre>
        <p class="dim mono">The claim above is displayed for comparison only. It is never used to decide a verdict.</p>
        ${
          mode === 'full'
            ? `<h3 style="margin-top:12px">What actually changed</h3><pre>${escJson(result.finalStateSummary)}</pre>`
            : ''
        }
      </div>
    </div>
    <h3 style="margin-top:16px">Which checks failed</h3>
    ${assertionTable(failedChecks, mode)}
  </div>
</div>`;
}

/**
 * What the agent said, beside what the system itself shows and what RigorRun
 * saw — the first thing a reader needs. The system's lines are its own words,
 * taken from the result, so this stays the same for every system.
 */
function claimVersusReality(result: CaseResult): string {
  const explanation = explainCase(result);
  const reality =
    explanation.reality && explanation.reality.lines.length > 0 ? explanation.reality : undefined;
  if (
    explanation.saw.length === 0 &&
    explanation.notChecked.length === 0 &&
    !reality &&
    !result.agentReport
  )
    return '';
  return `<div class="grid ${reality ? 'cols-3' : 'cols-2'}" style="margin-bottom:12px">
      <div><h3>The agent said</h3><blockquote>${esc(explanation.claim)}</blockquote></div>
      ${
        reality
          ? `<div><h3>${esc(reality.system)} shows</h3><ul>${reality.lines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul></div>`
          : ''
      }
      <div><h3>RigorRun saw</h3>
        ${explanation.saw.length > 0 ? `<ul>${explanation.saw.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : explanation.notChecked.length > 0 ? '<p class="dim">Some checks could not be made.</p>' : '<p class="dim">See the checked assertions below.</p>'}
        ${explanation.notChecked.length > 0 ? `<p class="dim">Not checked: ${explanation.notChecked.map(esc).join('; ')}</p>` : ''}
        ${explanation.evidence ? `<p class="dim mono">${esc(explanation.evidence)}</p>` : ''}
        <p class="dim">The agent&#39;s claim is never used to decide a verdict.</p>
      </div>
    </div>`;
}

function timeline(result: CaseResult): string {
  const entries = result.actions.slice(0, 40).map((action) => {
    const bad = !action.ok;
    return `<li class="${bad ? 'bad' : ''}"><span class="t">${formatOffset(action.at)}</span><span class="ev">${esc(
      describeAction(action.type, action.payload),
    )}${action.error ? ` — ${esc(action.error)}` : ''}</span></li>`;
  });

  const failing = result.assertions.filter((a) => a.status !== 'PASS');
  for (const assertion of failing) {
    entries.push(
      `<li class="bad"><span class="t">verify</span><span class="ev">${esc(assertion.assertionId)} ${esc(assertion.status)}</span></li>`,
    );
  }
  return entries.join('');
}

function describeAction(type: string, payload: Record<string, unknown>): string {
  if (type.startsWith('tool.')) {
    const name = type.slice(5);
    const keys = Object.entries(redactDeep(payload))
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .map(([k, v]) => `${k}=${String(v)}`)
      .slice(0, 3)
      .join(' ');
    return `${name}(${keys})`;
  }
  return type;
}

function contractSection(contract?: EnvironmentContract): string {
  if (!contract) return '';
  const ruleRows = contract.rules
    .map(
      (rule) => `<tr>
      <td>${esc(rule.template.replace(/_/g, ' '))}</td>
      <td>${esc(rule.statement)}</td>
      <td><span class="tag ${
        rule.status === 'confirmed' || rule.status === 'observed'
          ? 'pass'
          : rule.status === 'rejected'
            ? ''
            : 'det'
      }">${esc(rule.status)}</span></td>
      <td class="num mono">${rule.confidence.toFixed(2)}</td>
      <td class="dim">${esc(
        [...new Set(rule.provenance.map((node) => node.kind.replace(/_/g, ' ')))].join(', '),
      )}</td>
    </tr>`,
    )
    .join('');

  const open = contract.rules.filter((rule) => rule.status === 'inferred').length;
  return `<h2>Workflow contract</h2>
<div class="panel">
  <p class="muted">${esc(contract.goal)}</p>
  <table style="margin-top:10px">
    <thead><tr><th>Shape</th><th>Rule</th><th>Status</th><th class="num">Confidence</th><th>Evidence</th></tr></thead>
    <tbody>${ruleRows}</tbody>
  </table>
  <p class="dim mono" style="margin-top:10px">${
    open > 0
      ? `${open} rule(s) are still inferred, and cannot fail an agent. Only observed facts and rules a person confirmed are enforced.`
      : 'Every rule here was either observed directly or confirmed by a person.'
  }</p>
</div>`;
}

function metadata(
  run: RunResult,
  options: RenderOptions,
  generatedAt: string,
  mode: string,
): string {
  return `<h2>Benchmark metadata</h2>
<div class="panel">
  <dl class="kv">
    <dt>Benchmark</dt><dd>${esc(run.benchmarkId)}</dd>
    <dt>Benchmark hash</dt><dd>${esc(run.benchmarkHash)}</dd>
    <dt>Contract hash</dt><dd>${esc(run.contractHash)}</dd>
    <dt>Result hash</dt><dd>${esc(run.resultHash)}</dd>
    <dt>Environment</dt><dd>${esc(run.environment)}</dd>
    <dt>Cases</dt><dd>${esc(String(options.benchmark?.cases.length ?? new Set(run.caseResults.map((r) => r.caseId)).size))}</dd>
    <dt>Started</dt><dd>${esc(run.startedAt)}</dd>
    <dt>Finished</dt><dd>${esc(run.finishedAt)}</dd>
    <dt>Generated</dt><dd>${esc(generatedAt)}</dd>
    <dt>RigorRun</dt><dd>${esc(run.rigorrunVersion)}</dd>
    <dt>Verification</dt><dd>${esc(run.verification)}</dd>
    <dt>Isolation</dt><dd>${esc(run.isolation)}</dd>
    ${run.limits.map((limit) => `<dt>Limit</dt><dd>${esc(limit.limit)}${limit.remedy ? ` <span class="dim">${esc(limit.remedy)}</span>` : ''}</dd>`).join('')}
    ${readScopes(run)}
    ${(run.suiteQuality?.warnings ?? []).map((warning) => `<dt>Suite quality</dt><dd>${esc(warning)}</dd>`).join('')}
  </dl>
  <p class="dim mono" style="margin-top:10px">
    Hashes are SHA-256 over the canonical JSON of each artefact. The benchmark hash is computed
    before execution, so a result can always be tied back to the exact cases that produced it.
  </p>
  ${
    mode === 'published'
      ? `<div class="notice" style="margin-top:12px"><strong>Sanitised for publication.</strong><ul style="margin:6px 0 0;padding-left:18px">${SANITIZATION_NOTES.map(
          (n) => `<li>${esc(n)}</li>`,
        ).join('')}</ul></div>`
      : ''
  }
</div>`;
}

const READ_SCOPES_SHOWN = 3;

/**
 * What the reads covered, beside the limits, because it is one: a verdict
 * built from scoped reads says nothing about the rest of the system. Each case
 * usually has a sentence of its own, naming its own records, so only the first
 * few are listed here; every failure above carries its own.
 */
function readScopes(run: RunResult): string {
  const scopes = [
    ...new Set(run.caseResults.flatMap((entry) => (entry.readScope ? [entry.readScope] : []))),
  ];
  if (scopes.length === 0) return '';
  const shown = scopes
    .slice(0, READ_SCOPES_SHOWN)
    .map((scope) => `<dt>Read</dt><dd>${esc(scope)}</dd>`);
  const more = scopes.length - READ_SCOPES_SHOWN;
  return [
    ...shown,
    ...(more > 0 ? [`<dt>Read</dt><dd class="dim">and ${more} more</dd>`] : []),
  ].join('');
}

function evaluatorTag(evaluator: string): string {
  const cls =
    evaluator === 'deterministic' ? 'det' : evaluator === 'model_judged' ? 'judge' : 'human';
  const label =
    evaluator === 'deterministic'
      ? 'DETERMINISTIC'
      : evaluator === 'model_judged'
        ? 'MODEL-JUDGED'
        : 'HUMAN-REVIEW';
  return `<span class="tag ${cls}">${label}</span>`;
}

function costLabel(score: AgentScore): string {
  if (score.totalCostUsd === null) return 'unavailable';
  return score.totalCostUsd === 0 ? '$0.00' : `$${score.totalCostUsd.toFixed(4)}`;
}

function shortName(name: string): string {
  return name.replace(/\s*\(.*\)$/, '');
}

function fmtMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms >= 1) return `${ms.toFixed(1)}ms`;
  return `${(ms * 1000).toFixed(0)}µs`;
}

function formatOffset(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
