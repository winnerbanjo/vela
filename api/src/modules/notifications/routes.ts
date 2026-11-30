import type { Notification } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../platform/config.js';
import { createAuthGuards } from '../../platform/auth.js';
import { NotFoundError } from '../../platform/errors.js';

/** Workspace notifications. Mounted at /api/notifications. */

const idSchema = z.string().uuid();

const listQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    unreadOnly: z.enum(['true', 'false']).optional(),
  })
  .strict();

function serializeNotification(notification: Notification) {
  return {
    id: notification.id,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    href: notification.href,
    read: notification.readAt !== null,
    createdAt: notification.createdAt.toISOString(),
  };
}

export const notificationRoutes: FastifyPluginAsync<{ config: AppConfig }> = async (
  app,
  { config },
) => {
  const guards = createAuthGuards(app, config);

  app.get('/', { preHandler: guards.requireMerchant }, async (request) => {
    const merchantId = request.auth?.merchantId as string;
    const query = listQuery.parse(request.query);

    const [notifications, unreadCount] = await Promise.all([
      app.db.notification.findMany({
        where: {
          merchantId,
          ...(query.unreadOnly === 'true' ? { readAt: null } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: query.limit,
      }),
      app.db.notification.count({ where: { merchantId, readAt: null } }),
    ]);

    return {
      notifications: notifications.map(serializeNotification),
      unreadCount,
    };
  });

  app.post('/read-all', { preHandler: guards.requireMerchant }, async (request) => {
    const merchantId = request.auth?.merchantId as string;
    const result = await app.db.notification.updateMany({
      where: { merchantId, readAt: null },
      data: { readAt: new Date() },
    });

    return { updated: result.count };
  });

  app.post<{ Params: { id: string } }>(
    '/:id/read',
    { preHandler: guards.requireMerchant },
    async (request) => {
      const merchantId = request.auth?.merchantId as string;
      const id = idSchema.parse(request.params.id);

      const result = await app.db.notification.updateMany({
        where: { id, merchantId, readAt: null },
        data: { readAt: new Date() },
      });
      if (result.count === 0) {
        const existing = await app.db.notification.findFirst({
          where: { id, merchantId },
          select: { id: true },
        });
        if (!existing) throw new NotFoundError('Notification not found');
      }

      const notification = await app.db.notification.findFirstOrThrow({
        where: { id, merchantId },
      });
      return { notification: serializeNotification(notification) };
    },
  );
};
