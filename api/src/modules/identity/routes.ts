import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../platform/config.js';
import {
  AccountInactiveError,
  ConflictError,
  NotFoundError,
  RateLimitedError,
  SignupIncompleteError,
  UnauthorizedError,
  ValidationError,
} from '../../platform/errors.js';
import {
  ACCESS_TOKEN_TTL,
  createAuthGuards,
  setSessionCookie,
  clearSessionCookie,
  sessionCookieName,
} from '../../platform/auth.js';
import { writeAudit } from '../../platform/audit.js';
import { isValidSlug, slugify } from '../../shared/slug.js';
import {
  COUNTRIES,
  normalizePhone,
  isSupportedCountry,
  SUPPORTED_CURRENCIES,
} from '../../shared/phone.js';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  assertPasswordPolicy,
  getDummyPasswordHash,
  hashPassword,
  verifyPassword,
} from './password.js';
import { deriveOtpPepper } from './tokens.js';
import { consumeOtp, issueOtp } from './otp.js';
import { createSession, revokeAllSessions, revokeSession, rotateSession } from './session.js';
import { SIGNUP_TTL_DAYS, purgeExpiredSignups, reserveStoreSlug, signupStep } from './signup.js';

/**
 * Identity routes. Mounted at /api/auth.
 *
 * Signup is a four-step wizard, matching the reference architecture:
 *
 *   1. POST /register/basic       -> temp signup + 6-digit email code
 *   2. POST /register/verify-otp  -> mark the temp signup verified
 *   3. POST /register/store       -> claim a store slug and details
 *   4. POST /register/finalize    -> atomically create user + active store,
 *                                    enqueue store provisioning, start session
 *
 * No user or merchant row exists before step 4. Login resumes an unfinished
 * signup with SIGNUP_INCOMPLETE and the step to continue from, but only after
 * the presented password matches the temp signup, so the response cannot be
 * used to discover emails.
 */

const emailSchema = z.string().trim().toLowerCase().email().max(320);
const passwordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);
const codeSchema = z.string().regex(/^\d{6}$/, 'Code must be six digits');
const countrySchema = z
  .string()
  .trim()
  .length(2, 'Use a two-letter country code')
  .transform((value) => value.toUpperCase());
const currencySchema = z
  .string()
  .trim()
  .length(3, 'Use a three-letter currency code')
  .transform((value) => value.toUpperCase());

const basicSignupSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: emailSchema,
    phone: z.string().trim().min(1).max(32),
    country: countrySchema,
    password: passwordSchema,
  })
  .strict();

const verifySignupSchema = z.object({ email: emailSchema, code: codeSchema }).strict();

const reserveStoreSchema = z
  .object({
    email: emailSchema,
    name: z.string().trim().min(2).max(120),
    slug: z.string().trim().optional(),
    category: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{1,31}$/, 'Category must be lowercase, such as beauty'),
    address: z.string().trim().min(5).max(200),
    currency: currencySchema,
  })
  .strict();

const finalizeSignupSchema = z.object({ email: emailSchema }).strict();

const resendOtpSchema = z.object({ email: emailSchema }).strict();
const loginSchema = z
  .object({ email: emailSchema, password: z.string().max(PASSWORD_MAX_LENGTH) })
  .strict();
const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200).optional() }).strict();
const forgotPasswordSchema = z.object({ email: emailSchema }).strict();
const resetPasswordSchema = z
  .object({ email: emailSchema, code: codeSchema, password: passwordSchema })
  .strict();
const acceptInviteSchema = z
  .object({ email: emailSchema, code: codeSchema, password: passwordSchema })
  .strict();

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_LOGINS = 5;

interface PublicUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: string;
  readonly status: string;
  readonly merchantId: string | null;
}

function publicUser(user: {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  merchantId: string | null;
}): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    merchantId: user.merchantId,
  };
}

function requestMeta(request: FastifyRequest): {
  ip: string | undefined;
  userAgent: string | undefined;
} {
  const userAgent = request.headers['user-agent'];
  return {
    ip: request.ip,
    userAgent: typeof userAgent === 'string' ? userAgent : undefined,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

export const identityRoutes: FastifyPluginAsync<{ config: AppConfig }> = async (
  app,
  { config },
) => {
  const guards = createAuthGuards(app, config);
  const pepper = deriveOtpPepper(config.jwtSecret);
  const cookieName = sessionCookieName(config);

  function signAccessToken(
    user: {
      id: string;
      role: string;
      merchantId: string | null;
    },
    sessionId: string,
  ): string {
    return app.jwt.sign(
      { sub: user.id, sid: sessionId, role: user.role, merchantId: user.merchantId },
      { expiresIn: ACCESS_TOKEN_TTL },
    );
  }

  function devCode(code: string): Record<string, string> {
    // Production never exposes the code; email delivery lands with Resend.
    return config.isProduction ? {} : { devCode: code };
  }

  async function startSession(
    reply: FastifyReply,
    user: { id: string; role: string; merchantId: string | null },
    meta: { ip: string | undefined; userAgent: string | undefined },
  ) {
    const session = await createSession(app.db, user.id, meta);
    setSessionCookie(reply, config, session.token, session.expiresAt);
    return {
      accessToken: signAccessToken(user, session.sessionId),
      expiresIn: ACCESS_TOKEN_TTL,
      session,
    };
  }

  // -------------------------------------------------------------------------
  // Signup wizard
  // -------------------------------------------------------------------------

  // The wizard renders its country and currency selectors from the same table
  // the validator uses, so the UI cannot offer a combination the API rejects.
  app.get('/register/options', async () => ({
    countries: Object.values(COUNTRIES).map((country) => ({
      code: country.code,
      name: country.name,
      dialCode: country.dialCode,
      currency: country.currency,
    })),
    currencies: [...SUPPORTED_CURRENCIES].sort(),
  }));

  app.post(
    '/register/basic',
    // The strict limit is per email inside issueOtp (5 per 10 minutes). This
    // route limit only contains one IP flooding many different emails.
    { config: { rateLimit: { max: 60, timeWindow: '10 minutes' } } },
    async (request, reply) => {
      const body = basicSignupSchema.parse(request.body);
      assertPasswordPolicy(body.password, { email: body.email, name: body.name });

      if (!isSupportedCountry(body.country)) {
        throw new ValidationError('Select a supported country');
      }
      const phone = normalizePhone(body.phone, body.country);
      if (!phone) {
        throw new ValidationError(
          `Enter a valid phone number for ${body.country} in international format`,
        );
      }

      await purgeExpiredSignups(app.db);

      const existingUser = await app.db.user.findFirst({
        where: { email: body.email, deletedAt: null },
        select: { id: true },
      });
      if (existingUser) {
        throw new ConflictError('An account with this email already exists');
      }

      const existing = await app.db.signupAttempt.findUnique({ where: { email: body.email } });
      if (existing?.emailVerifiedAt) {
        // Verified but not finalized: let the client resume rather than
        // creating a second temp record or revealing anything else.
        throw new SignupIncompleteError(signupStep(existing), body.email);
      }

      const passwordHash = await hashPassword(body.password);
      const meta = requestMeta(request);
      const expiresAt = existing?.expiresAt ?? new Date(Date.now() + SIGNUP_TTL_DAYS * 86_400_000);

      let otpCode: string;
      try {
        otpCode = await app.db.$transaction(async (tx) => {
          // Upsert, as the reference does: repeating step 1 before verification
          // refreshes the details without extending the 7-day temp lifetime.
          const attempt = await tx.signupAttempt.upsert({
            where: { email: body.email },
            create: {
              email: body.email,
              name: body.name,
              phone,
              country: body.country,
              passwordHash,
              expiresAt,
            },
            update: { name: body.name, phone, country: body.country, passwordHash },
          });

          const otp = await issueOtp(tx, pepper, {
            email: attempt.email,
            purpose: 'verify_email',
            ip: meta.ip ?? null,
          });
          return otp.code;
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictError('An account with this email already exists');
        }
        throw error;
      }

      request.log.info({ email: body.email }, 'signup started');

      return reply.status(existing ? 200 : 201).send({
        message: 'Enter the six-digit code sent to your email.',
        email: body.email,
        step: 'verify_otp',
        expiresAt: expiresAt.toISOString(),
        ...devCode(otpCode),
      });
    },
  );

  app.post(
    '/register/verify-otp',
    { config: { rateLimit: { max: 120, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = verifySignupSchema.parse(request.body);

      const attempt = await app.db.signupAttempt.findUnique({ where: { email: body.email } });
      if (!attempt || attempt.expiresAt <= new Date()) {
        throw new UnauthorizedError('That code is invalid or has expired');
      }

      if (attempt.emailVerifiedAt) {
        return reply.send({
          message: 'Email already verified.',
          verified: true,
          step: 'store',
        });
      }

      await consumeOtp(app.db, pepper, {
        email: body.email,
        purpose: 'verify_email',
        code: body.code,
      });

      await app.db.signupAttempt.update({
        where: { id: attempt.id },
        data: { emailVerifiedAt: new Date() },
      });

      return reply.send({
        message: 'Email verified. Tell us about your store.',
        verified: true,
        step: 'store',
      });
    },
  );

  app.post(
    '/register/store',
    { config: { rateLimit: { max: 120, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = reserveStoreSchema.parse(request.body);
      const slug = body.slug ?? slugify(body.name);

      if (!isValidSlug(slug)) {
        throw new ValidationError('Store URL must be 3-63 lowercase letters, numbers, or hyphens');
      }
      if (!SUPPORTED_CURRENCIES.has(body.currency)) {
        throw new ValidationError('Choose a supported currency');
      }

      const attempt = await app.db.signupAttempt.findUnique({ where: { email: body.email } });
      if (!attempt || attempt.expiresAt <= new Date()) {
        throw new NotFoundError('Signup not found or expired');
      }
      if (!attempt.emailVerifiedAt) {
        throw new SignupIncompleteError('verify_otp', body.email);
      }

      await app.db.$transaction(async (tx) => {
        await reserveStoreSlug(tx, {
          signupId: attempt.id,
          slug,
          expiresAt: attempt.expiresAt,
        });

        await tx.signupAttempt.update({
          where: { id: attempt.id },
          data: {
            storeName: body.name,
            storeSlug: slug,
            category: body.category,
            address: body.address,
            currency: body.currency,
          },
        });
      });

      return reply.send({
        message: 'Store name reserved. Review and finish setup.',
        step: 'finalize',
        store: {
          name: body.name,
          slug,
          category: body.category,
          address: body.address,
          currency: body.currency,
        },
      });
    },
  );

  app.post(
    '/register/finalize',
    { config: { rateLimit: { max: 60, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = finalizeSignupSchema.parse(request.body);

      await purgeExpiredSignups(app.db);

      const attempt = await app.db.signupAttempt.findUnique({ where: { email: body.email } });
      if (!attempt) {
        throw new NotFoundError('Signup not found or expired');
      }
      if (!attempt.emailVerifiedAt) {
        throw new SignupIncompleteError('verify_otp', body.email);
      }
      if (!attempt.storeSlug || !attempt.storeName) {
        throw new SignupIncompleteError('store', body.email);
      }

      const meta = requestMeta(request);
      const now = new Date();

      let created;
      try {
        created = await app.db.$transaction(async (tx) => {
          const reservation = await tx.slugReservation.findUnique({
            where: { slug: attempt.storeSlug as string },
          });
          if (!reservation || reservation.signupId !== attempt.id) {
            throw new SignupIncompleteError('store', body.email);
          }

          const duplicate = await tx.user.findFirst({
            where: { email: attempt.email, deletedAt: null },
            select: { id: true },
          });
          if (duplicate) {
            throw new ConflictError('An account with this email already exists');
          }

          // The store is usable immediately (ACTIVE/APPROVED in the reference
          // model); there is no separate onboarding service or checklist.
          const merchant = await tx.merchant.create({
            data: {
              name: attempt.storeName as string,
              slug: attempt.storeSlug as string,
              trade: attempt.category ?? 'other',
              location: attempt.address,
              contactEmail: attempt.email,
              phone: attempt.phone,
              currency: attempt.currency ?? 'NGN',
              // Approved and usable immediately (the reference's ACTIVE /
              // APPROVED). Publishing the public page stays an explicit step.
              status: 'active',
            },
          });

          const user = await tx.user.create({
            data: {
              merchantId: merchant.id,
              email: attempt.email,
              name: attempt.name,
              phone: attempt.phone,
              role: 'owner',
              status: 'active',
              passwordHash: attempt.passwordHash,
              emailVerifiedAt: now,
            },
          });

          await tx.slugReservation.update({
            where: { slug: merchant.slug },
            data: { signupId: null, merchantId: merchant.id, expiresAt: null },
          });

          // Same-transaction outbox row: store provisioning cannot be lost even
          // if the process dies before the response is sent. In a monolith the
          // store id already exists, so the reference's StoreCreatedWithId
          // round trip collapses into this local consumer.
          await tx.outboxEvent.create({
            data: {
              topic: 'store.created',
              aggregateId: merchant.id,
              payload: {
                merchantId: merchant.id,
                ownerId: user.id,
                name: merchant.name,
                slug: merchant.slug,
              },
            },
          });

          await writeAudit(tx, {
            merchantId: merchant.id,
            actorId: user.id,
            actorRole: 'owner',
            action: 'merchant.registered',
            entityType: 'merchant',
            entityId: merchant.id,
            after: { slug: merchant.slug, trade: merchant.trade, step: 'finalize' },
            ip: meta.ip ?? null,
            userAgent: meta.userAgent ?? null,
            requestId: request.id,
          });

          // The temp record and its codes are deleted, exactly as finalize
          // removes the TempUser in the reference flow.
          await tx.otpCode.deleteMany({ where: { email: attempt.email, purpose: 'verify_email' } });
          await tx.signupAttempt.delete({ where: { id: attempt.id } });

          const session = await createSession(tx, user.id, meta);

          return { merchant, user, session };
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictError('That store URL or email was just taken');
        }
        throw error;
      }

      setSessionCookie(reply, config, created.session.token, created.session.expiresAt);

      request.log.info(
        { userId: created.user.id, merchantId: created.merchant.id },
        'merchant registered',
      );

      return reply.status(201).send({
        message: 'Store created.',
        step: 'complete',
        user: publicUser(created.user),
        merchant: {
          id: created.merchant.id,
          name: created.merchant.name,
          slug: created.merchant.slug,
          status: created.merchant.status,
          currency: created.merchant.currency,
        },
        accessToken: signAccessToken(created.user, created.session.sessionId),
        expiresIn: ACCESS_TOKEN_TTL,
      });
    },
  );

  app.post(
    '/resend-otp',
    { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } },
    async (request, reply) => {
      const body = resendOtpSchema.parse(request.body);
      const generic = {
        message: 'If the account needs verification, a new code has been sent.',
      };

      const attempt = await app.db.signupAttempt.findUnique({ where: { email: body.email } });
      if (attempt && attempt.expiresAt > new Date() && !attempt.emailVerifiedAt) {
        const otp = await issueOtp(app.db, pepper, {
          email: body.email,
          purpose: 'verify_email',
          ip: request.ip,
        });
        return reply.status(202).send({ ...generic, ...devCode(otp.code) });
      }

      const invited = await app.db.user.findFirst({
        where: { email: body.email, status: 'invited', deletedAt: null },
        select: { id: true },
      });
      if (invited) {
        const otp = await issueOtp(app.db, pepper, {
          email: body.email,
          purpose: 'staff_invite',
          userId: invited.id,
          ip: request.ip,
        });
        return reply.status(202).send({ ...generic, ...devCode(otp.code) });
      }

      return reply.status(202).send(generic);
    },
  );

  // -------------------------------------------------------------------------
  // Sign in and sessions
  // -------------------------------------------------------------------------

  app.post(
    '/login',
    { config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = loginSchema.parse(request.body);
      const since = new Date(Date.now() - LOGIN_WINDOW_MS);

      const failures = await app.db.loginAttempt.count({
        where: { email: body.email, succeeded: false, createdAt: { gt: since } },
      });
      if (failures >= MAX_FAILED_LOGINS) {
        throw new RateLimitedError('Too many failed attempts. Try again in 15 minutes.');
      }

      const [user, attempt] = await Promise.all([
        app.db.user.findFirst({
          where: { email: body.email, deletedAt: null },
          orderBy: { createdAt: 'asc' },
          include: { merchant: true },
        }),
        app.db.signupAttempt.findUnique({ where: { email: body.email } }),
      ]);
      const pendingSignup = attempt && attempt.expiresAt > new Date() ? attempt : null;

      // Always perform a real argon2 verification so unknown emails, wrong
      // passwords, and abandoned signups take comparable time.
      const storedHash =
        user?.passwordHash ??
        (user ? null : pendingSignup?.passwordHash) ??
        (await getDummyPasswordHash());
      const valid = await verifyPassword(storedHash, body.password);
      const success = Boolean(user && valid && user.passwordHash && user.status === 'active');

      await app.db.loginAttempt.create({
        data: { email: body.email, ip: request.ip, succeeded: success },
      });

      if (!valid) {
        throw new UnauthorizedError('Invalid email or password');
      }
      if (!user) {
        // The password matched the temp signup, so this is safe to disclose to
        // the person who started it; a wrong password took the generic path.
        if (pendingSignup) {
          throw new SignupIncompleteError(signupStep(pendingSignup), body.email);
        }
        throw new UnauthorizedError('Invalid email or password');
      }

      if (user.status !== 'active') {
        throw new AccountInactiveError(
          user.status === 'suspended'
            ? 'This account has been suspended. Contact support.'
            : 'This account has not been activated yet.',
        );
      }

      // Store status and roles are read live on every request. This replaces
      // the reference's store-service lookup + 24-hour roles token: there is no
      // stale role window to exploit.
      if (
        user.merchantId &&
        (!user.merchant || user.merchant.status !== 'active' || user.merchant.deletedAt)
      ) {
        throw new AccountInactiveError('This store is not active. Contact support.');
      }

      await app.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

      const meta = requestMeta(request);
      const session = await startSession(reply, user, meta);

      return reply.send({
        message: 'Signed in.',
        user: publicUser(user),
        accessToken: session.accessToken,
        expiresIn: session.expiresIn,
      });
    },
  );

  app.post('/refresh', async (request, reply) => {
    const body = refreshSchema.parse(request.body ?? {});
    const cookies = request.cookies as Record<string, string | undefined>;
    const presented = cookies[cookieName] ?? body.refreshToken;

    if (!presented) {
      throw new UnauthorizedError('Session is no longer valid');
    }

    const meta = requestMeta(request);
    const rotated = await rotateSession(app.db, presented, meta);
    const user = await app.db.user.findUnique({
      where: { id: rotated.userId },
      include: { merchant: true },
    });

    if (!user || user.deletedAt || user.status !== 'active') {
      throw new UnauthorizedError('Session is no longer valid');
    }
    if (
      user.merchantId &&
      (!user.merchant || user.merchant.status !== 'active' || user.merchant.deletedAt)
    ) {
      throw new UnauthorizedError('Session is no longer valid');
    }

    setSessionCookie(reply, config, rotated.token, rotated.expiresAt);

    return reply.send({
      message: 'Session refreshed.',
      user: publicUser(user),
      accessToken: signAccessToken(user, rotated.sessionId),
      expiresIn: ACCESS_TOKEN_TTL,
    });
  });

  app.post('/logout', { preHandler: guards.authenticate }, async (request, reply) => {
    if (request.auth) {
      await revokeSession(app.db, request.auth.sessionId);
    }
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });

  app.post(
    '/forgot-password',
    { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = forgotPasswordSchema.parse(request.body);
      const generic = {
        message: 'If an account exists for that email, a reset code has been sent.',
      };

      const user = await app.db.user.findFirst({
        where: { email: body.email, deletedAt: null, status: 'active' },
        select: { id: true },
      });

      if (!user) {
        return reply.status(202).send(generic);
      }

      const otp = await issueOtp(app.db, pepper, {
        email: body.email,
        purpose: 'reset_password',
        userId: user.id,
        ip: request.ip,
      });

      return reply.status(202).send({ ...generic, ...devCode(otp.code) });
    },
  );

  app.post(
    '/reset-password',
    { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = resetPasswordSchema.parse(request.body);

      const user = await app.db.user.findFirst({
        where: { email: body.email, deletedAt: null },
        select: { id: true, name: true },
      });
      if (!user) {
        throw new UnauthorizedError('That code is invalid or has expired');
      }

      assertPasswordPolicy(body.password, { email: body.email, name: user.name });

      await consumeOtp(app.db, pepper, {
        email: body.email,
        purpose: 'reset_password',
        code: body.code,
      });

      const passwordHash = await hashPassword(body.password);
      await app.db.$transaction(async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
        await revokeAllSessions(tx, user.id, 'password_reset');
      });

      return reply.send({ message: 'Password updated. Sign in with your new password.' });
    },
  );

  app.post(
    '/accept-invite',
    { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = acceptInviteSchema.parse(request.body);

      const user = await app.db.user.findFirst({
        where: { email: body.email, status: 'invited', deletedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      if (!user) {
        throw new UnauthorizedError('That invitation is invalid or has expired');
      }

      assertPasswordPolicy(body.password, { email: body.email, name: user.name });

      await consumeOtp(app.db, pepper, {
        email: body.email,
        purpose: 'staff_invite',
        code: body.code,
      });

      const passwordHash = await hashPassword(body.password);
      const activated = await app.db.user.update({
        where: { id: user.id },
        data: { passwordHash, status: 'active', emailVerifiedAt: new Date() },
      });

      await writeAudit(app.db, {
        merchantId: activated.merchantId,
        actorId: activated.id,
        actorRole: activated.role,
        action: 'staff.invite_accepted',
        entityType: 'user',
        entityId: activated.id,
        ip: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
        requestId: request.id,
      });

      const meta = requestMeta(request);
      const session = await startSession(reply, activated, meta);

      return reply.send({
        message: 'Welcome to the team.',
        user: publicUser(activated),
        accessToken: session.accessToken,
        expiresIn: session.expiresIn,
      });
    },
  );

  app.get('/me', { preHandler: guards.requireMerchant }, async (request) => {
    const userId = request.auth?.userId;
    const user = userId
      ? await app.db.user.findUnique({
          where: { id: userId },
          include: { merchant: true },
        })
      : null;

    if (!user || !user.merchant) {
      throw new UnauthorizedError('Session is no longer valid');
    }

    return {
      user: publicUser(user),
      merchant: {
        id: user.merchant.id,
        name: user.merchant.name,
        slug: user.merchant.slug,
        trade: user.merchant.trade,
        timezone: user.merchant.timezone,
        currency: user.merchant.currency,
        status: user.merchant.status,
        provisionedAt: user.merchant.provisionedAt?.toISOString() ?? null,
      },
    };
  });
};
