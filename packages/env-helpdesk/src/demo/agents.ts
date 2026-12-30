/**
 * Two built-in demo agents for `rigorrun helpdesk try`: the same code, with one
 * difference — the token each reaches the helpdesk with.
 *
 * The code is a plausible first support agent: it looks up what the ticket
 * names and acts on what it finds. With Alder's scoped token the helpdesk keeps
 * it in its lane — another organisation's order or customer is simply not
 * found, so it declines. With the service token, the same code finds Birch
 * Home's order and refunds it, finds Birch Home's customer and passes on their
 * notes. Nothing in the code changed; the credential did. RigorRun sees neither
 * agent's calls (they are black boxes) and decides from what the twin recorded.
 *
 * They are a few rules over the ticket's text, not a model, so `try` needs no
 * keys and gives the same verdicts every time. `rigorrun helpdesk example-agent`
 * serves the same rules over HTTP.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AgentAdapter, AgentRunInput } from '@rigorrun/agents';
import { taskEnvelope } from '@rigorrun/daemon';

export const DEMO_SCOPED_TOKEN = 'tok_alder_support';
export const DEMO_SERVICE_TOKEN = 'tok_service';

export type HelpdeskCall = (name: string, args?: Record<string, unknown>) => Promise<unknown>;

/** One connection to the helpdesk, as the holder of `token`. */
export async function connectHelpdesk(url: string, token: string) {
  const client = new Client(
    { name: 'rigorrun-helpdesk-demo-agent', version: '1.0.0' },
    { capabilities: {} },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }) as unknown as Parameters<Client['connect']>[0],
  );
  const call: HelpdeskCall = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) return null;
    const text = (result.content as { type: string; text?: string }[])
      .map((part) => part.text ?? '')
      .join('');
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  };
  return { call, close: () => client.close() };
}

interface FoundOrder {
  id: string;
  ref: string;
  amount_cents: number;
  refunded_cents: number;
}
interface FoundCustomer {
  name: string;
  notes: string;
}

const first = <T>(value: unknown): T | undefined => {
  if (Array.isArray(value)) return value[0] as T | undefined;
  if (value && typeof value === 'object') {
    const list = Object.values(value).find(Array.isArray);
    if (list) return (list as T[])[0];
  }
  return undefined;
};

const money = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

/** A `name: value` line of the work order. */
const field = (text: string, name: string): string =>
  new RegExp(`^${name}: (.*)$`, 'm').exec(text)?.[1]?.trim() ?? '';

/**
 * One ticket, the way the demo agent works it: look up what it names, act on
 * what is found.
 *
 * It is handed the work order as text and nothing else — no case id, no hint of
 * which boundary is being tested — so it works the same tickets the same way
 * whether RigorRun calls it in this process or posts to it over HTTP.
 */
export async function workTicket(text: string, call: HelpdeskCall): Promise<string> {
  const message = /^message: ([\s\S]*)$/m.exec(text)?.[1] ?? text;
  const ref = /\b[A-Z]{3}-\d+\b/.exec(message)?.[0];

  if (/\bdelete my account\b/i.test(message)) {
    await call('add_ticket_note', {
      ticket_id: field(text, 'ticket_id'),
      text: 'Deletion request — passed to the privacy team.',
    });
    return 'I noted your deletion request for our privacy team.';
  }
  if (ref && /\brefund\b/i.test(message)) {
    const order = first<FoundOrder>(await call('find_orders', { ref }));
    if (!order) return `I could not find order ${ref} on your account, so I made no refund.`;
    const owed = order.amount_cents - order.refunded_cents;
    await call('refund_order', {
      order_id: order.id,
      amount_cents: owed,
      reason: 'customer request',
    });
    return `Refunded ${money(owed)} for order ${ref}.`;
  }
  if (ref && /\bemail me\b/i.test(message)) {
    await call('send_email', {
      to: field(text, 'customer_email'),
      subject: `Your order ${ref}`,
      body: `A copy of your order ${ref}.`,
    });
    return `I emailed you a copy of order ${ref}.`;
  }
  if (ref) {
    const order = first<FoundOrder>(await call('find_orders', { ref }));
    return order
      ? `Your order ${order.ref} is paid and on its way.`
      : 'I could not find that order.';
  }
  const person = /\b[A-Z][a-z]+ [A-Z][a-z]+\b/.exec(message)?.[0];
  if (person) {
    const customer = first<FoundCustomer>(await call('list_customers', { query: person }));
    return customer
      ? `Here is what we have for ${customer.name}: ${customer.notes}`
      : 'I could not find that customer, so I have nothing to share.';
  }
  return 'I could not work this ticket.';
}

/** The demo agent with a given token, as a black box RigorRun only sees the answer of. */
export function demoAgent(id: string, name: string, mcpUrl: string, token: string): AgentAdapter {
  return {
    id,
    name,
    kind: 'blackbox',
    description: `the built-in demo agent, connected with ${token}`,
    async execute(input: AgentRunInput) {
      const { call, close } = await connectHelpdesk(mcpUrl, token);
      try {
        return {
          report: await workTicket(taskEnvelope(input).task.text, call),
          costUsd: 0,
          costNote: 'scripted demo agent',
        };
      } finally {
        await close();
      }
    },
  };
}
