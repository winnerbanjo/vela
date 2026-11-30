import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/apps/api/app.js';
import { resetDatabase } from '../helpers/db.js';
import { createAccount, TEST_ORIGIN } from '../helpers/account.js';
import { hasDatabase, testConfig } from '../helpers/config.js';

describe.skipIf(!hasDatabase)('inbox conversations', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp(testConfig({ CORS_ORIGINS: TEST_ORIGIN }));
  });

  beforeEach(async () => {
    await resetDatabase(app.db);
  });

  afterAll(async () => {
    await app.close();
  });

  function auth(cookie: string) {
    return { cookie, origin: TEST_ORIGIN };
  }

  async function seedConversation(
    merchantId: string,
    overrides: {
      channel?: 'whatsapp' | 'email' | 'instagram' | 'tiktok' | 'agent';
      contactName?: string;
      status?: 'open' | 'pending' | 'closed';
      unreadCount?: number;
      body?: string;
      minutesAgo?: number;
    } = {},
  ) {
    const createdAt = new Date(Date.now() - (overrides.minutesAgo ?? 5) * 60_000);
    return app.db.conversation.create({
      data: {
        merchantId,
        channel: overrides.channel ?? 'whatsapp',
        contactName: overrides.contactName ?? `Client ${randomUUID().slice(0, 6)}`,
        contactPhone: '+2348012345678',
        status: overrides.status ?? 'open',
        unreadCount: overrides.unreadCount ?? 1,
        lastMessageAt: createdAt,
        messages: {
          create: {
            merchantId,
            direction: 'inbound',
            author: 'customer',
            body: overrides.body ?? 'Do you have an opening tomorrow?',
            status: 'received',
            createdAt,
          },
        },
      },
    });
  }

  it('requires a session', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/conversations' });
    expect(response.statusCode).toBe(401);
  });

  it('lists the merchant threads newest first with the last message', async () => {
    const account = await createAccount(app);
    const older = await seedConversation(account.merchantId, {
      contactName: 'Older Client',
      minutesAgo: 60,
      body: 'An older question',
    });
    const newer = await seedConversation(account.merchantId, {
      channel: 'email',
      contactName: 'Newer Client',
      status: 'pending',
      minutesAgo: 2,
      body: 'A new question',
    });

    const response = await app.inject({
      method: 'GET',
      url: '/api/conversations',
      headers: auth(account.cookie),
    });

    expect(response.statusCode).toBe(200);
    const conversations = response.json().conversations;
    expect(conversations).toHaveLength(2);
    expect(conversations[0].id).toBe(newer.id);
    expect(conversations[0]).toMatchObject({
      channel: 'email',
      contactName: 'Newer Client',
      status: 'pending',
      unreadCount: 1,
      lastMessage: { body: 'A new question', direction: 'inbound' },
    });
    expect(conversations[1].id).toBe(older.id);
  });

  it('filters by status and channel', async () => {
    const account = await createAccount(app);
    await seedConversation(account.merchantId, { status: 'pending', channel: 'whatsapp' });
    await seedConversation(account.merchantId, { status: 'open', channel: 'instagram' });

    const pending = await app.inject({
      method: 'GET',
      url: '/api/conversations?status=pending',
      headers: auth(account.cookie),
    });
    expect(pending.json().conversations).toHaveLength(1);

    const instagram = await app.inject({
      method: 'GET',
      url: '/api/conversations?channel=instagram',
      headers: auth(account.cookie),
    });
    expect(instagram.json().conversations).toHaveLength(1);
    expect(instagram.json().conversations[0].channel).toBe('instagram');
  });

  it('returns a thread in chronological order and marks it read', async () => {
    const account = await createAccount(app);
    const conversation = await seedConversation(account.merchantId, { unreadCount: 3 });
    await app.db.message.create({
      data: {
        merchantId: account.merchantId,
        conversationId: conversation.id,
        direction: 'outbound',
        author: 'merchant',
        body: 'Yes, we have 10am open.',
        status: 'sent',
        createdAt: new Date(),
      },
    });

    const thread = await app.inject({
      method: 'GET',
      url: `/api/conversations/${conversation.id}`,
      headers: auth(account.cookie),
    });

    expect(thread.statusCode).toBe(200);
    expect(thread.json().conversation.messages).toHaveLength(2);
    expect(thread.json().conversation.messages[0].direction).toBe('inbound');
    expect(thread.json().conversation.messages[1].direction).toBe('outbound');

    const read = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/read`,
      headers: auth(account.cookie),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().conversation.unreadCount).toBe(0);

    const stored = await app.db.conversation.findUnique({ where: { id: conversation.id } });
    expect(stored?.unreadCount).toBe(0);
  });

  it('sends a reply, updates the thread, and audits it without the body', async () => {
    const account = await createAccount(app);
    const conversation = await seedConversation(account.merchantId, { status: 'pending' });
    const before = conversation.lastMessageAt;

    const response = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      headers: auth(account.cookie),
      payload: { body: 'We can do 4:15 PM today. Shall I hold the chair?' },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().message).toMatchObject({
      direction: 'outbound',
      author: 'merchant',
      status: 'sent',
      body: 'We can do 4:15 PM today. Shall I hold the chair?',
    });

    const stored = await app.db.conversation.findUnique({ where: { id: conversation.id } });
    expect(stored?.status).toBe('open');
    expect(stored?.lastMessageAt.getTime()).toBeGreaterThan(before.getTime());

    const audit = await app.db.auditLog.findFirst({ where: { action: 'message.sent' } });
    expect(audit?.entityId).toBe(conversation.id);
    expect(JSON.stringify(audit?.after ?? {})).not.toContain('Shall I hold');
  });

  it('notifies the merchant when a conversation is marked pending', async () => {
    const account = await createAccount(app);
    const conversation = await seedConversation(account.merchantId, {
      status: 'open',
      contactName: 'Bola Needreply',
    });

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/conversations/${conversation.id}`,
      headers: auth(account.cookie),
      payload: { status: 'pending' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().conversation.status).toBe('pending');

    const notification = await app.db.notification.findFirst({
      where: { merchantId: account.merchantId, type: 'inbox' },
    });
    expect(notification?.title).toContain('Bola Needreply is waiting for a reply');

    await app.inject({
      method: 'PATCH',
      url: `/api/conversations/${conversation.id}`,
      headers: auth(account.cookie),
      payload: { status: 'pending' },
    });
    const count = await app.db.notification.count({
      where: { merchantId: account.merchantId, type: 'inbox' },
    });
    expect(count).toBe(1);
  });

  it('creates a thread with an initial message', async () => {
    const account = await createAccount(app);

    const response = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: auth(account.cookie),
      payload: {
        channel: 'agent',
        contactName: 'Vela Assistant',
        message: 'What should I focus on today?',
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().conversation).toMatchObject({
      channel: 'agent',
      contactName: 'Vela Assistant',
      status: 'open',
      lastMessage: { body: 'What should I focus on today?', author: 'merchant' },
    });
  });

  it('rejects an empty reply and a conversation belonging to another merchant', async () => {
    const owner = await createAccount(app);
    const stranger = await createAccount(app);
    const conversation = await seedConversation(owner.merchantId);

    const empty = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      headers: auth(owner.cookie),
      payload: { body: '   ' },
    });
    expect(empty.statusCode).toBe(400);

    const foreignRead = await app.inject({
      method: 'GET',
      url: `/api/conversations/${conversation.id}`,
      headers: auth(stranger.cookie),
    });
    expect(foreignRead.statusCode).toBe(404);

    const foreignReply = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      headers: auth(stranger.cookie),
      payload: { body: 'Hijack attempt' },
    });
    expect(foreignReply.statusCode).toBe(404);
  });
});
