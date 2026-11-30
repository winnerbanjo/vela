import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/apps/api/app.js';
import { createAuthGuards } from '../../src/platform/auth.js';
import { DEFAULT_TOOL_TITLE, dispatchOutbox } from '../../src/modules/onboarding/outbox.js';
import { cookieFrom, resetDatabase } from '../helpers/db.js';
import { hasDatabase, testConfig } from '../helpers/config.js';
import { reserveStore, startSignup, verifySignup } from '../helpers/account.js';

const ORIGIN = 'http://localhost:3030';
const PASSWORD = 'correct horse battery staple';

function uniqueEmail(prefix = 'owner'): string {
  return `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
}

interface SignupInput {
  readonly name?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly country?: string;
  readonly password?: string;
}

async function basic(app: FastifyInstance, overrides: SignupInput = {}) {
  const email = overrides.email ?? uniqueEmail();
  return app.inject({
    method: 'POST',
    url: '/api/auth/register/basic',
    headers: { origin: ORIGIN },
    payload: {
      name: overrides.name ?? 'Teniola Adebayo',
      email,
      phone: overrides.phone ?? '+2348012345678',
      country: overrides.country ?? 'NG',
      password: overrides.password ?? PASSWORD,
    },
  });
}

async function verifiedSignup(app: FastifyInstance) {
  const started = await startSignup(app);
  await verifySignup(app, started.email, started.devCode);
  return started;
}

async function finalizedAccount(app: FastifyInstance) {
  const signup = await verifiedSignup(app);
  await reserveStore(app, signup);
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register/finalize',
    headers: { origin: ORIGIN },
    payload: { email: signup.email },
  });
  expect(response.statusCode).toBe(201);
  return { signup, response, cookie: cookieFrom(response.headers) };
}

describe.skipIf(!hasDatabase)('identity routes', () => {
  let app: FastifyInstance;
  const config = testConfig({ CORS_ORIGINS: ORIGIN });

  beforeAll(async () => {
    app = await buildApp(config);
    const guards = createAuthGuards(app, config);
    app.get('/test/owner-only', { preHandler: guards.requireRole('owner') }, async () => ({
      ok: true,
    }));
  });

  beforeEach(async () => {
    await resetDatabase(app.db);
  });

  afterAll(async () => {
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Step 1 — basic
  // -------------------------------------------------------------------------

  it('exposes the same country and currency options the wizard validates', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/register/options',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().countries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'NG', dialCode: '234', currency: 'NGN' }),
      ]),
    );
    expect(response.json().currencies).toContain('NGN');
  });

  it('step 1 creates only a temporary signup and sends a six-digit code', async () => {
    const response = await basic(app);
    expect(response.statusCode).toBe(201);

    const body = response.json();
    expect(body).toMatchObject({ email: expect.any(String), step: 'verify_otp' });
    expect(body.devCode).toMatch(/^\d{6}$/);
    expect(body.expiresAt).toEqual(expect.any(String));

    const attempt = await app.db.signupAttempt.findFirst({ where: { email: body.email } });
    expect(attempt).not.toBeNull();
    expect(attempt?.emailVerifiedAt).toBeNull();
    expect(attempt?.storeSlug).toBeNull();
    expect(attempt?.phone).toBe('+2348012345678');
    expect(attempt?.passwordHash?.startsWith('$argon2id$')).toBe(true);
    expect(attempt?.passwordHash).not.toContain(PASSWORD);

    // Nothing that can sign in or receive money exists yet.
    expect(await app.db.user.count()).toBe(0);
    expect(await app.db.merchant.count()).toBe(0);
    expect(await app.db.session.count()).toBe(0);
  });

  it('step 1 accepts local phone spellings but rejects a foreign dialling code', async () => {
    const local = await basic(app, { phone: '0801 234 5678' });
    expect(local.statusCode).toBe(201);
    expect((await app.db.signupAttempt.findFirst())?.phone).toBe('+2348012345678');

    const mismatched = await basic(app, {
      email: uniqueEmail(),
      country: 'GH',
      phone: '+2348012345678',
    });
    expect(mismatched.statusCode).toBe(400);
    expect(mismatched.json().code).toBe('VALIDATION_ERROR');

    const badLength = await basic(app, { email: uniqueEmail(), phone: '0801234' });
    expect(badLength.statusCode).toBe(400);
  });

  it('step 1 is resumable before verification and invalidates the previous code', async () => {
    const first = await basic(app);
    const second = await basic(app, { email: first.json().email });

    expect(second.statusCode).toBe(200);
    expect(second.json().step).toBe('verify_otp');

    const oldCode = first.json().devCode as string;
    const stale = await app.inject({
      method: 'POST',
      url: '/api/auth/register/verify-otp',
      payload: { email: first.json().email, code: oldCode },
    });
    expect(stale.statusCode).toBe(401);

    const fresh = await app.inject({
      method: 'POST',
      url: '/api/auth/register/verify-otp',
      payload: { email: first.json().email, code: second.json().devCode as string },
    });
    expect(fresh.statusCode).toBe(200);
  });

  it('issues at most five codes per ten minutes for one signup', async () => {
    const email = uniqueEmail();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await basic(app, { email });
      expect([200, 201]).toContain(response.statusCode);
    }

    const sixth = await basic(app, { email });
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json().code).toBe('RATE_LIMITED');
  });

  it('does not expose the OTP when NODE_ENV is production', async () => {
    const productionApp = await buildApp(
      testConfig({
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://app.vela.test',
        PAYMENT_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      }),
    );
    try {
      const response = await productionApp.inject({
        method: 'POST',
        url: '/api/auth/register/basic',
        headers: { origin: 'https://app.vela.test' },
        payload: {
          name: 'Teniola Adebayo',
          email: uniqueEmail(),
          phone: '+2348012345678',
          country: 'NG',
          password: PASSWORD,
        },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().devCode).toBeUndefined();
    } finally {
      await productionApp.close();
    }
  });

  // -------------------------------------------------------------------------
  // Step 2 — verify OTP
  // -------------------------------------------------------------------------

  it('step 2 verifies the temp signup without creating a user or session', async () => {
    const started = await startSignup(app);
    const wrongCode = started.devCode === '000000' ? '111111' : '000000';

    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/register/verify-otp',
      payload: { email: started.email, code: wrongCode },
    });
    expect(wrong.statusCode).toBe(401);

    const verified = await app.inject({
      method: 'POST',
      url: '/api/auth/register/verify-otp',
      headers: { origin: ORIGIN },
      payload: { email: started.email, code: started.devCode },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json()).toMatchObject({ verified: true, step: 'store' });
    expect(verified.headers['set-cookie']).toBeUndefined();

    const attempt = await app.db.signupAttempt.findFirst({ where: { email: started.email } });
    expect(attempt?.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await app.db.user.count()).toBe(0);
    expect(await app.db.session.count()).toBe(0);
  });

  // -------------------------------------------------------------------------
  // Step 3 — reserve store
  // -------------------------------------------------------------------------

  it('step 3 refuses to run before the email is verified', async () => {
    const started = await startSignup(app);

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register/store',
      payload: {
        email: started.email,
        name: 'Studio Teni',
        slug: started.slug,
        category: 'beauty',
        address: '12 Allen Avenue, Ikeja, Lagos',
        currency: 'NGN',
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'SIGNUP_INCOMPLETE', step: 'verify_otp' });
  });

  it('step 3 claims the slug and rejects reserved or taken names', async () => {
    const first = await verifiedSignup(app);
    const reserved = await app.inject({
      method: 'POST',
      url: '/api/auth/register/store',
      payload: {
        email: first.email,
        name: 'API',
        slug: 'api',
        category: 'beauty',
        address: '12 Allen Avenue, Ikeja, Lagos',
        currency: 'NGN',
      },
    });
    expect(reserved.statusCode).toBe(409);
    expect(reserved.json().message).toMatch(/reserved/i);

    const reservedCase = await app.inject({
      method: 'POST',
      url: '/api/auth/register/store',
      payload: {
        email: first.email,
        name: 'App',
        slug: 'APP',
        category: 'beauty',
        address: '12 Allen Avenue, Ikeja, Lagos',
        currency: 'NGN',
      },
    });
    expect(reservedCase.statusCode).toBe(400);

    await reserveStore(app, first);
    const reservation = await app.db.slugReservation.findUnique({ where: { slug: first.slug } });
    expect(reservation?.signupId).not.toBeNull();
    expect(reservation?.merchantId).toBeNull();

    const other = await verifiedSignup(app);
    const taken = await app.inject({
      method: 'POST',
      url: '/api/auth/register/store',
      payload: {
        email: other.email,
        name: 'Another Studio',
        slug: first.slug,
        category: 'beauty',
        address: '5 Admiralty Way, Lekki, Lagos',
        currency: 'NGN',
      },
    });
    expect(taken.statusCode).toBe(409);
  });

  it('step 3 lets exactly one of two racing signups claim a slug', async () => {
    const first = await verifiedSignup(app);
    const second = await verifiedSignup(app);

    const payload = (email: string) => ({
      email,
      name: 'Race Studio',
      slug: 'race-studio',
      category: 'beauty',
      address: '12 Allen Avenue, Ikeja, Lagos',
      currency: 'NGN',
    });

    const [left, right] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/auth/register/store',
        payload: payload(first.email),
      }),
      app.inject({
        method: 'POST',
        url: '/api/auth/register/store',
        payload: payload(second.email),
      }),
    ]);

    expect([left.statusCode, right.statusCode].sort()).toEqual([200, 409]);
    expect(await app.db.slugReservation.count({ where: { slug: 'race-studio' } })).toBe(1);
  });

  it('step 3 rejects an unsupported currency', async () => {
    const started = await verifiedSignup(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register/store',
      payload: {
        email: started.email,
        name: 'Studio Teni',
        slug: started.slug,
        category: 'beauty',
        address: '12 Allen Avenue, Ikeja, Lagos',
        currency: 'XYZ',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
  });

  // -------------------------------------------------------------------------
  // Step 4 — finalize
  // -------------------------------------------------------------------------

  it('step 4 requires the store step', async () => {
    const started = await verifiedSignup(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register/finalize',
      payload: { email: started.email },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'SIGNUP_INCOMPLETE', step: 'store' });
  });

  it('step 4 creates an active store, owner, outbox row, and session atomically', async () => {
    const { signup, response, cookie } = await finalizedAccount(app);

    const body = response.json();
    expect(body).toMatchObject({
      step: 'complete',
      merchant: { slug: signup.slug, status: 'active' },
      user: { role: 'owner', status: 'active', email: signup.email },
      expiresIn: '3h',
    });
    expect(body.accessToken).toEqual(expect.any(String));
    expect(cookie).toMatch(/^vela_session=/);

    const merchant = await app.db.merchant.findUnique({ where: { slug: signup.slug } });
    expect(merchant?.status).toBe('active');
    // Approved immediately, but the empty storefront is not published for them.
    expect(merchant?.publishedAt).toBeNull();
    expect(merchant?.hasUnpublishedChanges).toBe(true);
    expect(merchant?.location).toBe('12 Allen Avenue, Ikeja, Lagos');
    if (!merchant) throw new Error('merchant was not created');

    const user = await app.db.user.findFirst({ where: { email: signup.email } });
    expect(user).toMatchObject({ role: 'owner', status: 'active', merchantId: merchant.id });
    expect(user?.passwordHash?.startsWith('$argon2id$')).toBe(true);
    if (!user) throw new Error('owner was not created');

    // The temp row is deleted and the claim belongs to the live store.
    expect(await app.db.signupAttempt.count()).toBe(0);
    const reservation = await app.db.slugReservation.findUnique({ where: { slug: signup.slug } });
    expect(reservation?.signupId).toBeNull();
    expect(reservation?.merchantId).toBe(merchant.id);
    expect(reservation?.expiresAt).toBeNull();

    const outbox = await app.db.outboxEvent.findFirst({ where: { topic: 'store.created' } });
    expect(outbox?.status).toBe('pending');
    expect(outbox?.aggregateId).toBe(merchant.id);

    const session = await app.db.session.findFirst({ where: { userId: user.id } });
    expect(session?.expiresAt).toBeInstanceOf(Date);
    const days = ((session?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(9.9);
    expect(days).toBeLessThan(10.1);

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe(signup.email);
  });

  it('step 4 cannot be replayed', async () => {
    const { signup } = await finalizedAccount(app);
    const replay = await app.inject({
      method: 'POST',
      url: '/api/auth/register/finalize',
      payload: { email: signup.email },
    });
    expect(replay.statusCode).toBe(404);
  });

  // -------------------------------------------------------------------------
  // Provisioning outbox
  // -------------------------------------------------------------------------

  it('the outbox seeds the default Size Chart tool once and marks the store provisioned', async () => {
    const { signup } = await finalizedAccount(app);

    const first = await dispatchOutbox(app.db);
    expect(first).toMatchObject({ processed: 1, retried: 0, failed: 0 });

    const merchant = await app.db.merchant.findUnique({ where: { slug: signup.slug } });
    expect(merchant?.provisionedAt).toBeInstanceOf(Date);
    if (!merchant) throw new Error('merchant was not created');

    const tools = await app.db.intakeTemplate.findMany({
      where: { merchantId: merchant.id, title: DEFAULT_TOOL_TITLE },
    });
    expect(tools).toHaveLength(1);
    expect(Array.isArray(tools[0]?.questions)).toBe(true);

    const event = await app.db.outboxEvent.findFirst({ where: { topic: 'store.created' } });
    expect(event?.status).toBe('processed');
    expect(event?.processedAt).toBeInstanceOf(Date);

    // A second sweep is a no-op and does not duplicate the tool.
    const second = await dispatchOutbox(app.db);
    expect(second).toEqual({ processed: 0, retried: 0, failed: 0 });
    expect(
      await app.db.intakeTemplate.count({
        where: { merchantId: merchant.id, title: DEFAULT_TOOL_TITLE },
      }),
    ).toBe(1);
  });

  // -------------------------------------------------------------------------
  // Sign in
  // -------------------------------------------------------------------------

  it('login resumes an unfinished signup with SIGNUP_INCOMPLETE after the password matches', async () => {
    const started = await startSignup(app);

    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: started.email, password: 'this is not the password' },
    });
    expect(wrong.statusCode).toBe(401);

    const resume = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: ORIGIN },
      payload: { email: started.email, password: started.password },
    });
    expect(resume.statusCode).toBe(409);
    expect(resume.json()).toMatchObject({
      code: 'SIGNUP_INCOMPLETE',
      step: 'verify_otp',
      email: started.email,
    });

    await verifySignup(app, started.email, started.devCode);
    const atStore = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: started.email, password: started.password },
    });
    expect(atStore.statusCode).toBe(409);
    expect(atStore.json().step).toBe('store');

    await reserveStore(app, started);
    const atFinalize = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: started.email, password: started.password },
    });
    expect(atFinalize.statusCode).toBe(409);
    expect(atFinalize.json().step).toBe('finalize');
  });

  it('login rejects an expired signup as a normal bad credential', async () => {
    const started = await startSignup(app);
    // Backdate both timestamps so the row still satisfies expires_at > created_at.
    await app.db.signupAttempt.updateMany({
      where: { email: started.email },
      data: {
        createdAt: new Date(Date.now() - 8 * 86_400_000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: started.email, password: started.password },
    });
    expect(response.statusCode).toBe(401);
  });

  it('signs in after finalize and identifies suspended accounts and stores', async () => {
    const { signup } = await finalizedAccount(app);

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: ORIGIN },
      payload: { email: signup.email, password: signup.password },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.email).toBe(signup.email);
    expect(login.json().expiresIn).toBe('3h');
    expect(cookieFrom(login.headers)).toMatch(/^vela_session=/);

    await app.db.user.updateMany({ where: { email: signup.email }, data: { status: 'suspended' } });
    const suspended = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: signup.email, password: signup.password },
    });
    expect(suspended.statusCode).toBe(403);
    expect(suspended.json().code).toBe('ACCOUNT_INACTIVE');

    await app.db.user.updateMany({ where: { email: signup.email }, data: { status: 'active' } });
    await app.db.merchant.updateMany({
      where: { slug: signup.slug },
      data: { status: 'suspended' },
    });
    const suspendedStore = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: signup.email, password: signup.password },
    });
    expect(suspendedStore.statusCode).toBe(403);
    expect(suspendedStore.json().code).toBe('ACCOUNT_INACTIVE');
  });

  it('authenticates /auth/me from the cookie but rejects it without one', async () => {
    const { signup, cookie } = await finalizedAccount(app);

    const anonymous = await app.inject({ method: 'GET', url: '/api/auth/me' });
    const authenticated = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie },
    });

    expect(anonymous.statusCode).toBe(401);
    expect(authenticated.statusCode).toBe(200);
    expect(authenticated.json().user.email).toBe(signup.email);
    expect(authenticated.json().merchant.slug).toBe(signup.slug);
  });

  it('accepts the access token as a bearer credential', async () => {
    const { response } = await finalizedAccount(app);
    const token = response.json().accessToken as string;

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(me.statusCode).toBe(200);
  });

  it('locks login after five failed attempts', async () => {
    const { signup } = await finalizedAccount(app);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: signup.email, password: 'wrong password here' },
      });
      expect(response.statusCode).toBe(401);
    }

    const locked = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: signup.email, password: signup.password },
    });

    expect(locked.statusCode).toBe(429);
    expect(locked.json().code).toBe('RATE_LIMITED');
  });

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  it('rotates the session on refresh and revokes the old token', async () => {
    const { cookie: firstCookie } = await finalizedAccount(app);

    const refreshed = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: firstCookie, origin: ORIGIN },
    });
    expect(refreshed.statusCode).toBe(200);

    const secondCookie = cookieFrom(refreshed.headers);
    expect(secondCookie).not.toBe(firstCookie);

    const newSession = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: secondCookie },
    });
    expect(newSession.statusCode).toBe(200);

    // Presenting the superseded token is treated as reuse: the family is burned.
    const oldSession = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: firstCookie },
    });
    expect(oldSession.statusCode).toBe(401);

    const afterReplay = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: secondCookie },
    });
    expect(afterReplay.statusCode).toBe(401);
  });

  it('revokes the whole session family when a rotated token is replayed', async () => {
    const { cookie: firstCookie } = await finalizedAccount(app);

    const refreshed = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: firstCookie, origin: ORIGIN },
    });
    const secondCookie = cookieFrom(refreshed.headers);

    const replay = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: firstCookie, origin: ORIGIN },
    });
    expect(replay.statusCode).toBe(401);

    const afterReplay = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: secondCookie },
    });
    expect(afterReplay.statusCode).toBe(401);

    const live = await app.db.session.count({ where: { revokedAt: null } });
    expect(live).toBe(0);
  });

  it('logs out by revoking the current session and clearing the cookie', async () => {
    const { cookie } = await finalizedAccount(app);

    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie, origin: ORIGIN },
    });
    expect(logout.statusCode).toBe(204);

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('resets the password and revokes existing sessions', async () => {
    const { signup, cookie } = await finalizedAccount(app);

    const forgot = await app.inject({
      method: 'POST',
      url: '/api/auth/forgot-password',
      payload: { email: signup.email },
    });
    expect(forgot.statusCode).toBe(202);
    const code = forgot.json().devCode as string;
    expect(code).toMatch(/^\d{6}$/);

    const reset = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { email: signup.email, code, password: 'a brand new passphrase' },
    });
    expect(reset.statusCode).toBe(200);

    const oldSession = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie },
    });
    expect(oldSession.statusCode).toBe(401);

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: ORIGIN },
      payload: { email: signup.email, password: 'a brand new passphrase' },
    });
    expect(login.statusCode).toBe(200);
  });

  it('rejects a state-changing cookie request from a foreign origin', async () => {
    const { cookie } = await finalizedAccount(app);

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie, origin: 'https://evil.test' },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('FORBIDDEN');
  });

  it('enforces role guards', async () => {
    const { cookie } = await finalizedAccount(app);

    const allowed = await app.inject({
      method: 'GET',
      url: '/test/owner-only',
      headers: { cookie },
    });
    const denied = await app.inject({
      method: 'GET',
      url: '/test/owner-only',
      headers: { cookie: cookie.replace('vela_session=', 'vela_session=broken') },
    });

    expect(allowed.statusCode).toBe(200);
    expect(denied.statusCode).toBe(401);
  });
});
