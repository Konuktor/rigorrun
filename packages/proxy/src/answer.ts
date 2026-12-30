/**
 * Reads the JSON-RPC messages out of an MCP server's HTTP answer while the
 * answer itself passes by untouched.
 *
 * A server may answer a call with one JSON document or with an event stream
 * that carries the answer somewhere in it, and either may be compressed the way
 * the agent asked for. What is read here is a copy: the agent gets the bytes
 * the server sent.
 */
import type { IncomingHttpHeaders } from 'node:http';
import type { Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

const MAX_ANSWER_BYTES = 64 * 1024 * 1024;

const DECODERS: Record<string, () => Transform> = {
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

export interface AnswerEnd {
  /** The answer's text, when it was not an event stream. */
  text: string;
  /** Why it could not be read to its end; absent when it was. */
  problem?: string;
}

export interface AnswerReader {
  write(chunk: Buffer): void;
  /** Everything that will come has come. Resolves once all of it is read. */
  end(): Promise<AnswerEnd>;
}

/** Splits an event stream into the data of its events. Lines may end in CR, LF or both. */
export class EventStream {
  private rest = '';
  private data: string[] = [];

  constructor(private readonly onData: (data: string) => void) {}

  write(text: string): void {
    // What was left over holds no line end, except a CR that waited for this.
    const from = Math.max(0, this.rest.length - 1);
    this.rest += text;
    let start = 0;
    for (let i = from; i < this.rest.length; i += 1) {
      const char = this.rest[i];
      if (char !== '\n' && char !== '\r') continue;
      // A CR at the very end may be half of a CRLF: wait for what follows.
      if (char === '\r' && i === this.rest.length - 1) break;
      this.line(this.rest.slice(start, i));
      if (char === '\r' && this.rest[i + 1] === '\n') i += 1;
      start = i + 1;
    }
    this.rest = this.rest.slice(start);
  }

  end(): void {
    if (this.rest !== '') this.line(this.rest.replace(/\r$/, ''));
    this.rest = '';
    this.line('');
  }

  private line(line: string): void {
    if (line === '') {
      if (this.data.length > 0) this.onData(this.data.join('\n'));
      this.data = [];
    } else if (line.startsWith('data:')) {
      this.data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
  }
}

/**
 * `onMessage` is called with every JSON value the answer carries: once for a
 * JSON document, once per event for a stream, as soon as each is complete.
 */
export function answerReader(
  headers: IncomingHttpHeaders,
  onMessage: (message: unknown) => void,
): AnswerReader {
  let problem: string | undefined;
  let bytes = 0;
  const kept: string[] = [];
  const utf8 = new TextDecoder();

  const parse = (text: string, what: string) => {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      problem ??= `${what} was not JSON`;
      return;
    }
    onMessage(message);
  };

  const stream = /^\s*text\/event-stream\b/i.test(headers['content-type'] ?? '')
    ? new EventStream((data) => {
        if (data.trim() !== '') parse(data, 'an event of the answer');
      })
    : undefined;

  const take = (text: string) => {
    if (stream) stream.write(text);
    else kept.push(text);
  };
  const read = (chunk: Buffer) => {
    bytes += chunk.length;
    // A stream may stay open for the whole run; only a document is held in memory.
    if (!stream && bytes > MAX_ANSWER_BYTES) {
      problem ??= `the answer was larger than ${MAX_ANSWER_BYTES / 1024 / 1024} MB`;
      kept.length = 0;
      return;
    }
    take(utf8.decode(chunk, { stream: true }));
  };

  const encoding = (headers['content-encoding'] ?? '').trim().toLowerCase();
  const plain = encoding === '' || encoding === 'identity';
  const decoder = plain ? undefined : DECODERS[encoding]?.();
  if (!plain && !decoder) problem = `the answer was compressed as "${encoding}"`;
  const decoded = decoder
    ? new Promise<void>((resolve) => {
        decoder.on('data', read);
        decoder.on('end', resolve);
        decoder.on('error', (error: Error) => {
          problem ??= `the answer could not be decompressed (${error.message})`;
          resolve();
        });
      })
    : Promise.resolve();

  return {
    write(chunk) {
      if (decoder) decoder.write(chunk);
      else if (plain) read(chunk);
    },
    async end() {
      decoder?.end();
      await decoded;
      take(utf8.decode());
      stream?.end();
      const text = kept.join('');
      if (!stream && problem === undefined && text.trim() !== '') parse(text, 'the answer');
      return { text, ...(problem === undefined ? {} : { problem }) };
    },
  };
}
