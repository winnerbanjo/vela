import type { Conversation, Message, Prisma } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../platform/config.js';
import { createAuthGuards } from '../../platform/auth.js';
import { writeAudit } from '../../platform/audit.js';
import { NotFoundError } from '../../platform/errors.js';
import { createNotification } from '../notifications/create.js';

/**
 * Inbox conversations and messages. Mounted at /api/conversations.
 *
 * Every query carries the session's merchant id; a foreign conversation id
 * returns 404 rather than 403 so ids cannot be probed across tenants.
 */

const idSchema = z.string().uuid();
const channelSchema = z.enum(['whatsapp', 'email', 'instagram', 'tiktok', 'agent']);
const statusSchema = z.enum(['open', 'pending', 'closed']);

const listQuery = z
  .object({
    status: statusSchema.optional(),
    channel: channelSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

const createSchema = z
  .object({
    channel: channelSchema,
    contactName: z.string().trim().min(2).max(120),
    contactHandle: z.string().trim().max(120).optional(),
    contactPhone: z.string().trim().max(32).optional(),
    contactEmail: z.string().trim().toLowerCase().email().max(320).optional(),
    subject: z.string().trim().max(200).optional(),
    message: z.string().trim().min(1).max(4000),
  })
  .strict();

const replySchema = z
  .object({
    body: z.string().trim().min(1).max(4000),
    author: z.enum(['merchant', 'agent']).default('merchant'),
  })
  .strict();

const patchSchema = z
  .object({
    status: statusSchema.optional(),
  })
  .strict();

function serializeMessage(message: Message) {
  return {
    id: message.id,
    direction: message.direction,
    author: message.author,
    body: message.body,
    status: message.status,
    createdAt: message.createdAt.toISOString(),
  };
}

function serializeConversation(
  conversation: Conversation & { messages: Message[] },
  includeMessages = false,
) {
  const last = includeMessages
    ? conversation.messages[conversation.messages.length - 1]
    : conversation.messages[0];
  return {
    id: conversation.id,
    channel: conversation.channel,
    contactName: conversation.contactName,
    contactHandle: conversation.contactHandle,
    contactPhone: conversation.contactPhone,
    contactEmail: conversation.contactEmail,
    subject: conversation.subject,
    status: conversation.status,
    unreadCount: conversation.unreadCount,
    lastMessageAt: conversation.lastMessageAt.toISOString(),
    lastMessage: last ? serializeMessage(last) : null,
    ...(includeMessages ? { messages: conversation.messages.map(serializeMessage) } : {}),
  };
}

const lastMessageInclude = {
  messages: { orderBy: { createdAt: 'desc' }, take: 1 },
} satisfies Prisma.ConversationInclude;

export const inboxRoutes: FastifyPluginAsync<{ config: AppConfig }> = async (app, { config }) => {
  const guards = createAuthGuards(app, config);
  const staffOnly = [guards.requireMerchant];

  async function findConversation(
    merchantId: string,
    id: string,
    includeMessages = false,
  ): Promise<Conversation & { messages: Message[] }> {
    const conversation = await app.db.conversation.findFirst({
      where: { id, merchantId },
      include: includeMessages
        ? { messages: { orderBy: { createdAt: 'asc' }, take: 200 } }
        : lastMessageInclude,
    });
    if (!conversation) throw new NotFoundError('Conversation not found');
    return conversation as Conversation & { messages: Message[] };
  }

  app.get('/', { preHandler: staffOnly }, async (request) => {
    const merchantId = request.auth?.merchantId as string;
    const query = listQuery.parse(request.query ?? {});

    const conversations = await app.db.conversation.findMany({
      where: {
        merchantId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.channel ? { channel: query.channel } : {}),
      },
      orderBy: { lastMessageAt: 'desc' },
      take: query.limit,
      include: lastMessageInclude,
    });

    return {
      conversations: conversations.map((conversation) => serializeConversation(conversation)),
    };
  });

  app.get<{ Params: { id: string } }>('/:id', { preHandler: staffOnly }, async (request) => {
    const merchantId = request.auth?.merchantId as string;
    const id = idSchema.parse(request.params.id);
    const conversation = await findConversation(merchantId, id, true);
    return { conversation: serializeConversation(conversation, true) };
  });

  app.post('/', { preHandler: staffOnly }, async (request, reply) => {
    const merchantId = request.auth?.merchantId as string;
    const body = createSchema.parse(request.body);

    const conversation = await app.db.$transaction(async (tx) => {
      const created = await tx.conversation.create({
        data: {
          merchantId,
          channel: body.channel,
          contactName: body.contactName,
          contactHandle: body.contactHandle ?? null,
          contactPhone: body.contactPhone ?? null,
          contactEmail: body.contactEmail ?? null,
          subject: body.subject ?? null,
          status: 'open',
          lastMessageAt: new Date(),
        },
      });
      await tx.message.create({
        data: {
          merchantId,
          conversationId: created.id,
          direction: 'outbound',
          author: 'merchant',
          body: body.message,
          status: 'sent',
        },
      });
      await writeAudit(tx, {
        merchantId,
        actorId: request.auth?.userId ?? null,
        actorRole: request.auth?.role ?? null,
        action: 'conversation.created',
        entityType: 'conversation',
        entityId: created.id,
        after: { channel: created.channel, contactName: created.contactName },
        ip: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
        requestId: request.id,
      });
      return created;
    });

    const loaded = await findConversation(merchantId, conversation.id);
    return reply.status(201).send({ conversation: serializeConversation(loaded) });
  });

  app.post<{ Params: { id: string } }>(
    '/:id/messages',
    { preHandler: staffOnly },
    async (request, reply) => {
      const merchantId = request.auth?.merchantId as string;
      const id = idSchema.parse(request.params.id);
      const body = replySchema.parse(request.body);
      await findConversation(merchantId, id);

      const message = await app.db.$transaction(async (tx) => {
        const sent = await tx.message.create({
          data: {
            merchantId,
            conversationId: id,
            direction: 'outbound',
            author: body.author,
            body: body.body,
            status: 'sent',
          },
        });
        await tx.conversation.update({
          where: { id },
          data: { lastMessageAt: sent.createdAt, status: 'open' },
        });
        await writeAudit(tx, {
          merchantId,
          actorId: request.auth?.userId ?? null,
          actorRole: request.auth?.role ?? null,
          action: 'message.sent',
          entityType: 'conversation',
          entityId: id,
          ip: request.ip,
          userAgent: request.headers['user-agent'] ?? null,
          requestId: request.id,
        });
        return sent;
      });

      return reply.status(201).send({ message: serializeMessage(message) });
    },
  );

  app.post<{ Params: { id: string } }>('/:id/read', { preHandler: staffOnly }, async (request) => {
    const merchantId = request.auth?.merchantId as string;
    const id = idSchema.parse(request.params.id);
    await findConversation(merchantId, id);

    const updated = await app.db.conversation.update({
      where: { id },
      data: { unreadCount: 0 },
    });
    return { conversation: { id: updated.id, unreadCount: 0 } };
  });

  app.patch<{ Params: { id: string } }>('/:id', { preHandler: staffOnly }, async (request) => {
    const merchantId = request.auth?.merchantId as string;
    const id = idSchema.parse(request.params.id);
    const body = patchSchema.parse(request.body);
    const current = await findConversation(merchantId, id);

    const updated = await app.db.$transaction(async (tx) => {
      const conversation = await tx.conversation.update({
        where: { id },
        data: { ...(body.status ? { status: body.status } : {}) },
      });
      if (body.status === 'pending' && current.status !== 'pending') {
        await createNotification(tx, {
          merchantId,
          type: 'inbox',
          title: `${current.contactName} is waiting for a reply`,
          body: `A ${current.channel} conversation needs your response.`,
          href: '/dashboard#inbox',
        });
      }
      return conversation;
    });
    return { conversation: { id: updated.id, status: updated.status } };
  });
};
