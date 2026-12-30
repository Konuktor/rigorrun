/** What an agent was given for one call, whatever shape the server gave it in. */
import { describe, expect, it } from 'vitest';
import type { GatewayCall } from '@rigorrun/proxy';
import { answersOf, stepOf } from '../src/recorded.ts';

const call = (over: Partial<GatewayCall>): GatewayCall => ({
  method: 'tools/call',
  from: 'agent',
  params: { name: 'look', arguments: { id: '1' } },
  at: 5,
  ...over,
});
const answered = (result: unknown) => call({ answer: { result } });
const data = (one: GatewayCall) => answersOf(one).map(({ data, ok }) => ({ data, ok }));
const text = (value: string) => ({ type: 'text', text: value });

describe('the answer of a tool', () => {
  it('is its data and its text, for an agent may read either', () => {
    expect(
      data(answered({ structuredContent: { id: 'a' }, content: [text('{"id":"b"}')] })),
    ).toEqual([
      { data: { id: 'a' }, ok: true },
      { data: { id: 'b' }, ok: true },
    ]);
  });

  it('is one list when it comes a part per item', () => {
    expect(data(answered({ content: [text('{"id":"a"}'), text('{"id":"b"}')] }))).toEqual([
      { data: [{ id: 'a' }, { id: 'b' }], ok: true },
    ]);
  });

  it('is one list when it comes a line per item, and never a part of one', () => {
    const lines = '{"id":"a"}\n{"id":"b"}\n';
    expect(data(answered({ content: [text(lines)] }))).toEqual([
      { data: [{ id: 'a' }, { id: 'b' }], ok: true },
    ]);
    expect(data(answered({ content: [text(lines), text('{"id":"c"}')] }))).toEqual([
      { data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], ok: true },
    ]);
    const cutOff = `${lines}{"id":"c`;
    expect(data(answered({ content: [text(cutOff)] }))).toEqual([{ data: cutOff, ok: true }]);
  });

  it('is prose where prose is all there is, and only searched where it stands beside data', () => {
    expect(data(answered({ content: [text('Nothing found.')] }))).toEqual([
      { data: 'Nothing found.', ok: true },
    ]);
    expect(
      data(answered({ structuredContent: { id: 'a' }, content: [text('Found one: a.')] })),
    ).toEqual([
      { data: { id: 'a' }, ok: true },
      { data: 'Found one: a.', ok: false },
    ]);
  });

  it('is what an embedded file says, and a link to one', () => {
    expect(
      data(
        answered({
          content: [
            { type: 'resource', resource: { uri: 'x://1', text: '{"id":"a"}' } },
            { type: 'resource_link', uri: 'x://2', name: 'b' },
          ],
        }),
      ),
    ).toEqual([
      { data: [{ id: 'a' }, { type: 'resource_link', uri: 'x://2', name: 'b' }], ok: true },
    ]);
  });

  it.each([
    ['an image', { type: 'image', data: 'AAAA', mimeType: 'image/png' }, 'type "image"'],
    ['a sound', { type: 'audio', data: 'AAAA', mimeType: 'audio/wav' }, 'type "audio"'],
    ['a binary file', { type: 'resource', resource: { uri: 'x://1', blob: 'AAAA' } }, 'binary'],
  ])('is said to be unreadable when it is %s, beside what could be read', (_name, part, words) => {
    const answers = answersOf(answered({ content: [text('{"id":"a"}'), part] }));
    expect(answers[0]).toMatchObject({ data: { id: 'a' }, ok: true });
    expect(answers[1]!.unread).toContain(words);
  });

  it('is the error it gave, which can hold a value too', () => {
    expect(data(call({ answer: { error: 'no such id: a' } }))).toEqual([
      { data: 'no such id: a', ok: false },
    ]);
    const failed = answered({ isError: true, content: [text('no such id: a')] });
    expect(JSON.stringify(data(failed))).toContain('no such id: a');
    expect(data(failed)[0]!.ok).toBe(false);
    expect(stepOf(failed)).toMatchObject({ ok: false, error: 'no such id: a' });
  });

  it('is nothing at all without being called unreadable', () => {
    expect(data(answered({ content: [] }))).toEqual([{ data: null, ok: true }]);
    expect(data(call({}))).toEqual([{ data: null, ok: false }]);
    expect(stepOf(call({}))).toMatchObject({ ok: false, error: 'the server did not answer' });
  });
});

describe('what is not a tool', () => {
  it('is known by its method, and read the same way', () => {
    const read = call({
      method: 'resources/read',
      params: { uri: 'x://1' },
      answer: { result: { contents: [{ uri: 'x://1', text: '{"id":"a"}' }] } },
    });
    expect(answersOf(read)).toEqual([
      { tool: 'resources/read', args: { uri: 'x://1' }, data: { id: 'a' }, ok: true },
    ]);
    expect(stepOf(read)).toMatchObject({ tool: 'resources/read', args: { uri: 'x://1' }, at: 5 });
    const prompt = { messages: [{ role: 'user', content: text('{"id":"a"}') }] };
    expect(data(call({ method: 'prompts/get', answer: { result: prompt } }))).toEqual([
      { data: prompt, ok: true },
    ]);
  });
});
