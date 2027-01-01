import { expect, type Page } from '@playwright/test';
import { installMockBridge, type TestFixture } from '../smoke/fixtures';
import { HOME, IDS, world } from './world';

/**
 * billing-api's files, and a session open beside them: for the guide's pictures
 * of the Files tab and a release's.
 */

export const ROOT = `${HOME}/billing-api`;
export const PTY = 'docs-files-agent';

type Fx = Required<Pick<TestFixture, 'dirListings' | 'files' | 'gitStatuses'>>;
type Listing = Fx['dirListings'][string];
type Entry = Listing['entries'][number];
type Contents = Fx['files'][string];
type Change = Fx['gitStatuses'][string]['changes'][number];

function entry(dir: string, name: string, over: Partial<Entry> = {}): Entry {
	return {
		name,
		path: `${dir}/${name}`,
		isDir: false,
		isSymlink: false,
		symlinkOutsideRoot: false,
		size: 2048,
		modifiedAt: null,
		ignored: false,
		...over,
	};
}

function listing(entries: Entry[]): Listing {
	return { entries, total: entries.length, truncated: false };
}

function contents(path: string, text: string): Contents {
	return {
		path,
		contents: text,
		size: new TextEncoder().encode(text).length,
		isBinary: false,
		truncated: false,
		lineCount: text.replace(/\n$/, '').split('\n').length,
		lossy: false,
		sopsEncrypted: false,
	};
}

function change(relPath: string, over: Partial<Change> = {}): Change {
	return {
		path: `${ROOT}/${relPath}`,
		relPath,
		group: 'unstaged',
		kind: 'modified',
		oldRelPath: null,
		additions: 12,
		deletions: 3,
		isBinary: false,
		...over,
	};
}

const RETRY_TS = `import { stripe } from '../stripe';
import { db } from '../db';
import type Stripe from 'stripe';

/** How long a delivery is remembered, so a retry of it is recognised. */
const SEEN_FOR_MS = 72 * 60 * 60 * 1000;

export interface RetryOutcome {
	invoiceId: string;
	duplicate: boolean;
}

/**
 * Handle a webhook delivery Stripe may already have sent.
 *
 * Stripe retries a delivery it saw no 2xx for, with the same event id, for
 * up to three days. The invoice is keyed on that id, so a retry finds the
 * row it created the first time instead of writing a second one.
 */
export async function handleInvoiceEvent(event: Stripe.Event): Promise<RetryOutcome> {
	const seen = await db.webhookEvents.find(event.id);
	if (seen && Date.now() - seen.receivedAt < SEEN_FOR_MS) {
		return { invoiceId: seen.invoiceId, duplicate: true };
	}

	const invoice = event.data.object as Stripe.Invoice;
	const row = await db.invoices.upsert({
		stripeInvoiceId: invoice.id,
		customerId: String(invoice.customer),
		amountDue: invoice.amount_due,
		currency: invoice.currency,
	});

	await db.webhookEvents.insert({ id: event.id, invoiceId: row.id, receivedAt: Date.now() });
	return { invoiceId: row.id, duplicate: false };
}

export async function replayFailed(since: Date): Promise<number> {
	const failed = await stripe.events.list({ created: { gte: Math.floor(since.getTime() / 1000) } });
	let replayed = 0;
	for (const event of failed.data) {
		if (event.type.startsWith('invoice.')) {
			await handleInvoiceEvent(event);
			replayed += 1;
		}
	}
	return replayed;
}
`;

const README = `---
title: billing-api
owner: payments
on_call: https://oncall.example.com/payments
---

# billing-api

Invoices, subscriptions and the Stripe webhooks that keep them in sync.

## Running it

\`\`\`sh
pnpm install
pnpm dev          # http://localhost:4010
pnpm test         # vitest, against a throwaway Postgres
\`\`\`

## How a payment flows

\`\`\`mermaid
graph LR
  Checkout --> Stripe
  Stripe -->|webhook| Handler[invoices/webhooks.ts]
  Handler --> Postgres
\`\`\`

| Event | Handled in |
| --- | --- |
| \`invoice.paid\` | \`webhooks.ts\` |
| \`invoice.payment_failed\` | \`retry.ts\` |
| \`customer.updated\` | \`sync.ts\` |

See [the runbook](docs/runbook.md) before replaying events in production.
`;

function billingTree(): Fx {
	const src = `${ROOT}/src`;
	const inv = `${src}/invoices`;
	return {
		dirListings: {
			[ROOT]: listing([
				entry(ROOT, '.github', { isDir: true }),
				entry(ROOT, 'docs', { isDir: true }),
				entry(ROOT, 'migrations', { isDir: true }),
				entry(ROOT, 'node_modules', { isDir: true, ignored: true }),
				entry(ROOT, 'src', { isDir: true }),
				entry(ROOT, 'tests', { isDir: true }),
				entry(ROOT, '.env.local', { ignored: true }),
				entry(ROOT, 'package.json'),
				entry(ROOT, 'pnpm-lock.yaml'),
				entry(ROOT, 'README.md'),
				entry(ROOT, 'tsconfig.json'),
			]),
			[src]: listing([
				entry(src, 'invoices', { isDir: true }),
				entry(src, 'subscriptions', { isDir: true }),
				entry(src, 'db.ts'),
				entry(src, 'server.ts'),
				entry(src, 'stripe.ts'),
			]),
			[inv]: listing([
				entry(inv, 'index.ts'),
				entry(inv, 'proration.ts'),
				entry(inv, 'retry.ts'),
				entry(inv, 'webhooks.ts'),
			]),
		},
		files: {
			[`${inv}/retry.ts`]: contents(`${inv}/retry.ts`, RETRY_TS),
			[`${ROOT}/README.md`]: contents(`${ROOT}/README.md`, README),
		},
		gitStatuses: {
			[ROOT]: {
				repoRoot: ROOT,
				branch: 'fix/duplicate-invoices',
				head: 'c0ffee1'.padEnd(40, '0'),
				changes: [
					change('src/invoices/retry.ts', { additions: 18, deletions: 4 }),
					change('src/invoices/webhooks.ts', { additions: 6, deletions: 9 }),
					change('migrations/0042_webhook_events.sql', {
						kind: 'untracked',
						additions: 14,
						deletions: 0,
					}),
				],
				total: 3,
				truncated: false,
			},
		},
	};
}

export function fixture(over: Partial<TestFixture> = {}): TestFixture {
	return { ...world(), ...billingTree(), terminalSpawnId: PTY, ...over };
}

const SESSION = `${IDS.billing.slice(0, 8)}-5e55-4000-8000-000000000001`;

/** A Claude Code-shaped screen, so the agent's side of the window is not blank. */
export async function agentScreen(page: Page): Promise<void> {
	const text = [
		'\x1b[38;5;174m✻\x1b[0m Welcome to \x1b[1mClaude Code\x1b[0m',
		'  \x1b[2mcwd: /home/ada/code/billing-api\x1b[0m',
		'',
		'\x1b[2m>\x1b[0m Stripe retries are duplicating invoices. Find out why and fix it.',
		'',
		'\x1b[37m●\x1b[0m I will start with how the webhook handler recognises a delivery it has',
		'  already seen.',
		'',
		'\x1b[32m●\x1b[0m \x1b[1mRead\x1b[0m(src/invoices/webhooks.ts)',
		'  \x1b[2m⎿  Read 84 lines\x1b[0m',
		'',
		'\x1b[32m●\x1b[0m \x1b[1mSearch\x1b[0m(pattern: "event.id", path: "src")',
		'  \x1b[2m⎿  Found 2 files\x1b[0m',
		'',
		'\x1b[37m●\x1b[0m The handler keys each invoice on the charge, not on the event, so a',
		'  retried delivery writes a second row. I will key it on the event id and',
		'  remember deliveries for three days.',
		'',
		'\x1b[32m●\x1b[0m \x1b[1mUpdate\x1b[0m(src/invoices/retry.ts)',
		'  \x1b[2m⎿  Updated with 18 additions and 4 removals\x1b[0m',
		'',
	].join('\r\n');
	await page.evaluate(
		([id, t]) => {
			const bytes = new TextEncoder().encode(t);
			let bin = '';
			for (const b of bytes) bin += String.fromCharCode(b);
			window.__FACTORAI_EMIT__?.('terminal:data', { id, bytesB64: btoa(bin) });
		},
		[PTY, text] as const,
	);
}

export async function openSessionWithTree(page: Page, over: Partial<TestFixture> = {}) {
	await installMockBridge(page, fixture(over));
	await page.goto(`/#/projects/${IDS.billing}/sessions/${SESSION}`);
	await expect(page.getByTestId('session-header').or(page.locator('.xterm').first())).toBeVisible();
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	const panel = page.getByTestId('file-tree-panel');
	await expect(panel.getByRole('button', { name: 'README.md' })).toBeVisible();
	await panel.getByRole('button', { name: 'src' }).click();
	await panel.getByRole('button', { name: 'invoices' }).click();
	await expect(panel.getByRole('button', { name: 'retry.ts' })).toBeVisible();
	return panel;
}

export async function blur(page: Page) {
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.mouse.move(-10, -10);
}
