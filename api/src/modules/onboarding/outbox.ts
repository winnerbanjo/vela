import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';

/**
 * Transactional outbox + store provisioning.
 *
 * The reference publishes `StoreCreated` to RabbitMQ; store-service consumes it,
 * seeds a default tool, and publishes `StoreCreatedWithId`. A monolith has no
 * broker and the store id already exists in the same transaction, so the
 * hand-off collapses into this local consumer: the same outbox row is claimed,
 * provisioning runs idempotently, and the work is retried until it succeeds.
 *
 * The worker polls every 30 seconds, matching the reference outbox worker.
 */

export const STORE_CREATED_TOPIC = 'store.created';
export const OUTBOX_INTERVAL_MS = 30_000;
export const DEFAULT_TOOL_TITLE = 'Size Chart';

const MAX_ATTEMPTS = 10;
const BATCH_SIZE = 20;
const LEASE_MS = 5 * 60 * 1000;

const storeCreatedPayload = z
  .object({
    merchantId: z.string().uuid(),
    ownerId: z.string().uuid(),
    name: z.string().min(1),
    slug: z.string().min(1),
  })
  .strict();

// Questions satisfy the jobs intake template schema: lowercase keys, a known
// type, and required flags. This is the monolith's "default Size Chart tool".
const SIZE_CHART_QUESTIONS = [
  { key: 'height_cm', label: 'Height (cm)', type: 'number', required: true },
  { key: 'chest_cm', label: 'Chest (cm)', type: 'number', required: true },
  { key: 'waist_cm', label: 'Waist (cm)', type: 'number', required: true },
  { key: 'hips_cm', label: 'Hips (cm)', type: 'number', required: true },
  {
    key: 'fit_notes',
    label: 'Anything else we should know about the fit?',
    type: 'long_text',
    required: false,
  },
] as const;

/** An error that retrying cannot fix (bad payload, deleted store). */
class PermanentOutboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentOutboxError';
  }
}

async function provisionStore(
  db: PrismaClient,
  payload: z.infer<typeof storeCreatedPayload>,
): Promise<void> {
  const merchant = await db.merchant.findFirst({
    where: { id: payload.merchantId, deletedAt: null },
    select: { id: true, provisionedAt: true },
  });
  if (!merchant) {
    throw new PermanentOutboxError('Store no longer exists');
  }

  // Idempotent by (merchant, title): a retry after a partial failure must not
  // create a second tool.
  const existing = await db.intakeTemplate.findFirst({
    where: { merchantId: merchant.id, title: DEFAULT_TOOL_TITLE },
    select: { id: true },
  });
  if (!existing) {
    await db.intakeTemplate.create({
      data: {
        merchantId: merchant.id,
        title: DEFAULT_TOOL_TITLE,
        questions: SIZE_CHART_QUESTIONS as unknown as Prisma.InputJsonValue,
      },
    });
  }

  if (!merchant.provisionedAt) {
    await db.merchant.update({
      where: { id: merchant.id },
      data: { provisionedAt: new Date() },
    });
  }
}

interface ClaimedEvent {
  readonly id: string;
  readonly topic: string;
  readonly aggregateId: string;
  readonly payload: unknown;
  readonly attempts: number;
}

async function handleEvent(db: PrismaClient, event: ClaimedEvent): Promise<void> {
  if (event.topic !== STORE_CREATED_TOPIC) {
    throw new PermanentOutboxError(`No consumer for topic ${event.topic}`);
  }
  const parsed = storeCreatedPayload.safeParse(event.payload);
  if (!parsed.success) {
    throw new PermanentOutboxError('Malformed store.created payload');
  }
  await provisionStore(db, parsed.data);
}

export interface OutboxDispatchOptions {
  readonly now?: Date;
  readonly onError?: (error: unknown, event: { id: string; topic: string }) => void;
}

export interface OutboxDispatchResult {
  readonly processed: number;
  readonly retried: number;
  readonly failed: number;
}

function backoffMs(attempts: number): number {
  return Math.min(OUTBOX_INTERVAL_MS * 2 ** attempts, 60 * 60 * 1000);
}

/**
 * Delivers due events once. Safe to call from tests and from the worker timer;
 * a row is claimed with a conditional UPDATE so two workers cannot both run it.
 */
export async function dispatchOutbox(
  db: PrismaClient,
  options: OutboxDispatchOptions = {},
): Promise<OutboxDispatchResult> {
  const now = options.now ?? new Date();

  // Recover rows whose worker died mid-delivery instead of leaving them stuck.
  await db.outboxEvent.updateMany({
    where: { status: 'processing', availableAt: { lte: now } },
    data: { status: 'pending', lastError: 'Delivery lease expired' },
  });

  const due = await db.outboxEvent.findMany({
    where: { status: 'pending', availableAt: { lte: now } },
    orderBy: { createdAt: 'asc' },
    take: BATCH_SIZE,
  });

  let processed = 0;
  let retried = 0;
  let failed = 0;

  for (const event of due) {
    const claimed = await db.outboxEvent.updateMany({
      where: { id: event.id, status: 'pending' },
      data: {
        status: 'processing',
        availableAt: new Date(now.getTime() + LEASE_MS),
      },
    });
    if (claimed.count !== 1) continue;

    try {
      await handleEvent(db, event);
      await db.outboxEvent.update({
        where: { id: event.id },
        data: { status: 'processed', processedAt: new Date(), lastError: null },
      });
      processed += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Provisioning failed';
      const attempts = event.attempts + 1;
      const terminal = error instanceof PermanentOutboxError || attempts >= MAX_ATTEMPTS;

      await db.outboxEvent.update({
        where: { id: event.id },
        data: terminal
          ? { status: 'failed', attempts, lastError: message.slice(0, 500) }
          : {
              status: 'pending',
              attempts,
              lastError: message.slice(0, 500),
              availableAt: new Date(now.getTime() + backoffMs(attempts)),
            },
      });

      if (terminal) failed += 1;
      else retried += 1;

      options.onError?.(error, { id: event.id, topic: event.topic });
    }
  }

  return { processed, retried, failed };
}

export interface OutboxSchedulerOptions {
  readonly intervalMs?: number;
  readonly onError?: (error: unknown) => void;
  readonly onResult?: (result: OutboxDispatchResult) => void;
}

/** Starts the 30-second worker loop. Returns a stop function for shutdown. */
export function startOutboxScheduler(
  db: PrismaClient,
  options: OutboxSchedulerOptions = {},
): () => void {
  const intervalMs = options.intervalMs ?? OUTBOX_INTERVAL_MS;
  let running = false;

  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const result = await dispatchOutbox(db, {
        onError: (error, event) => {
          options.onError?.(new Error(`${event.topic} delivery failed: ${String(error)}`));
        },
      });
      options.onResult?.(result);
    } catch (error) {
      options.onError?.(error);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  void tick();

  return () => clearInterval(timer);
}
