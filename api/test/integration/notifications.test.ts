import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/apps/api/app.js';
import { resetDatabase } from '../helpers/db.js';
import { createAccount, TEST_ORIGIN } from '../helpers/account.js';
import { hasDatabase, testConfig } from '../helpers/config.js';

describe.skipIf(!hasDatabase)('notifications', () => {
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

  it('records a staff notification and tracks read state per merchant', async () => {
    const account = await createAccount(app);

    const invite = await app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: auth(account.cookie),
      payload: { name: 'Ada Okafor', email: `ada.${Date.now()}@studioteni.test`, role: 'staff' },
    });
    expect(invite.statusCode).toBe(201);

    const list = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: auth(account.cookie),
    });
    expect(list.statusCode).toBe(200);
    const body = list.json();
    expect(body.unreadCount).toBe(1);
    expect(body.notifications).toHaveLength(1);
    expect(body.notifications[0]).toMatchObject({
      type: 'staff',
      title: 'Ada Okafor was invited to the workspace',
      read: false,
      href: '/dashboard#staff',
    });

    const id = body.notifications[0].id as string;
    const read = await app.inject({
      method: 'POST',
      url: `/api/notifications/${id}/read`,
      headers: auth(account.cookie),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().notification.read).toBe(true);

    const after = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: auth(account.cookie),
    });
    expect(after.json().unreadCount).toBe(0);

    const other = await createAccount(app);
    const otherList = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: auth(other.cookie),
    });
    expect(otherList.json().notifications).toHaveLength(0);

    const foreignRead = await app.inject({
      method: 'POST',
      url: `/api/notifications/${id}/read`,
      headers: auth(other.cookie),
    });
    expect(foreignRead.statusCode).toBe(404);
  });

  it('marks every notification read at once', async () => {
    const account = await createAccount(app);

    await app.db.notification.createMany({
      data: [
        { merchantId: account.merchantId, type: 'booking', title: 'New booking' },
        { merchantId: account.merchantId, type: 'payment', title: 'Payment received' },
      ],
    });

    const before = await app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: auth(account.cookie),
    });
    expect(before.json().unreadCount).toBe(2);

    const readAll = await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
      headers: auth(account.cookie),
    });
    expect(readAll.statusCode).toBe(200);
    expect(readAll.json().updated).toBe(2);

    const after = await app.inject({
      method: 'GET',
      url: '/api/notifications?unreadOnly=true',
      headers: auth(account.cookie),
    });
    expect(after.json().notifications).toHaveLength(0);
    expect(after.json().unreadCount).toBe(0);
  });
});
