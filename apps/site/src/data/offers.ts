import { PILOT_HREF } from '../site';

/**
 * What somebody can have, and on what terms. The home page and /access both
 * read this, so they cannot offer different things.
 *
 * Only what exists is written in the present tense: the runner is free today,
 * a pilot is work that is scoped and quoted, and the workspace is a proposal.
 * There is no price here because none has been agreed with anybody yet.
 */
export interface Offer {
  name: string;
  terms: string;
  audience: string;
  includes: string[];
  /** What the offer is not, on the card itself. */
  limit: string;
  cta: { label: string; href: string; variant: 'primary' | 'secondary' };
  featured?: boolean;
}

export const offers: Offer[] = [
  {
    name: 'Open-source runner',
    terms: 'Free · MIT · self-hosted',
    audience: 'For developers who want to check an agent themselves, today. No account and no subscription.',
    includes: [
      'Six permission tickets on the Helpdesk twin, seven refund tickets on Stripe test mode or its twin.',
      'Your own HTTP agent on those tickets, in the JSON it already takes: no code changes.',
      'An HTML report with the evidence, and a release gate for CI.',
    ],
    limit: 'Covers the bundled systems. Everything runs on your machine.',
    cta: { label: 'Start with the free runner', href: '/start', variant: 'secondary' },
  },
  {
    name: 'Scoped verification pilot',
    terms: 'Paid work · quoted after scoping',
    audience:
      'For a team whose agent acts for many customers, and who is about to face a customer’s security review, give the agent more autonomy, or change its model.',
    includes: [
      'One workflow in your own test environment, with the rules it must respect agreed in writing.',
      'Feasibility first: whether your system shows enough state, and can be reset, to decide a verdict.',
      'Cases for the failures you name, an evidence report, and a release check handed over to your CI.',
    ],
    limit:
      'Custom permission packs are not built yet: this is integration work, not a ready-made pack. A report can support a security review; it is not an audit.',
    cta: { label: 'Discuss a paid pilot', href: PILOT_HREF, variant: 'primary' },
    featured: true,
  },
  {
    name: 'Team workspace — planned',
    terms: 'Proposed subscription · not built yet',
    audience: 'For teams that would run these checks together. A proposal, not a paywall on the runner.',
    includes: [
      'Planned: shared run history and regression comparisons.',
      'Planned: approvals and managed workflow checks.',
    ],
    limit: 'No hosted tier, price or checkout today.',
    cta: { label: 'Read the product thesis', href: '/company', variant: 'secondary' },
  },
];
