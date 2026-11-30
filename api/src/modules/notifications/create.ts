import type { Prisma } from '@prisma/client';

/**
 * In-app notification writers. Call these inside the same transaction as the
 * event they describe so a notification can never announce work that rolled
 * back, and never goes missing when the work committed.
 */

export interface NotificationInput {
  merchantId: string;
  userId?: string | null;
  type: string;
  title: string;
  body?: string | null;
  href?: string | null;
}

export async function createNotification(db: Prisma.TransactionClient, input: NotificationInput) {
  return db.notification.create({
    data: {
      merchantId: input.merchantId,
      userId: input.userId ?? null,
      type: input.type.slice(0, 40),
      title: input.title.slice(0, 140),
      body: input.body?.slice(0, 500) ?? null,
      href: input.href?.slice(0, 300) ?? null,
    },
  });
}
