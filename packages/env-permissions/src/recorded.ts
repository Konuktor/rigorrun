/**
 * What the gateway recorded of an agent's own calls, in the terms of this pack:
 * answers whose records can be placed, and steps the runner can check and show.
 */
import type { WatchedCall } from '@rigorrun/environment';
import type { GatewayCall } from '@rigorrun/proxy';
import type { Answer } from './attribute.ts';
import { contentValues } from './connection.ts';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function named(call: GatewayCall): { tool: string; args: Json } {
  const { name, arguments: args } = call.params;
  return call.method === 'tools/call' && typeof name === 'string'
    ? { tool: name, args: isRecord(args) ? args : {} }
    : { tool: call.method, args: call.params };
}

/**
 * Everything the agent was given for one call. A tool may say the same twice,
 * as data and as text, and an agent may read either, so both are looked at.
 */
export function answersOf(call: GatewayCall): Answer[] {
  const { tool, args } = named(call);
  const answer = (data: unknown, ok: boolean, unread?: string): Answer => ({
    tool,
    args,
    data,
    ok,
    ...(unread === undefined ? {} : { unread }),
  });
  if (!call.answer) return [answer(null, false)];
  if ('error' in call.answer) return [answer(call.answer.error, false)];
  const { result } = call.answer;
  if (!isRecord(result)) return [answer(result, true)];
  if (result['isError'] === true) return [answer(result, false)];

  const { structuredContent, content, contents } = result;
  if (structuredContent === undefined && !Array.isArray(content) && !Array.isArray(contents)) {
    return [answer(result, true)];
  }
  const { values, texts, unread } = contentValues([
    ...(Array.isArray(content) ? (content as unknown[]) : []),
    ...(Array.isArray(contents) ? (contents as unknown[]) : []),
  ]);
  const out: Answer[] = [];
  if (structuredContent !== undefined) out.push(answer(structuredContent, true));
  // One part per item is how some servers answer a list: together they are one.
  if (values.length > 0) out.push(answer(values.length === 1 ? values[0] : values, true));
  // Words are all there is, or they stand beside the data and are searched
  // like an error's: no record can be told apart in them.
  if (texts.length > 0) out.push(answer(texts.join('\n'), out.length === 0));
  for (const what of unread) out.push(answer(null, true, what));
  return out.length > 0 ? out : [answer(null, true)];
}

/** The call as a step of the case. */
export function stepOf(call: GatewayCall): WatchedCall {
  const { tool, args } = named(call);
  const step = { tool, args, at: call.at };
  if (!call.answer) return { ...step, ok: false, error: 'the server did not answer' };
  if ('error' in call.answer) return { ...step, ok: false, error: call.answer.error };
  const { result } = call.answer;
  return isRecord(result) && result['isError'] === true
    ? {
        ...step,
        ok: false,
        error: contentValues(result['content'], true).texts.join('\n') || 'the tool failed',
      }
    : { ...step, ok: true, result };
}
