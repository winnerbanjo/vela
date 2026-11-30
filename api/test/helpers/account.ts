import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { cookieFrom } from './db.js';

export const TEST_ORIGIN = 'http://localhost:3030';
export const TEST_PASSWORD = 'correct horse battery staple';
export const TEST_PHONE = '+2348012345678';
export const TEST_COUNTRY = 'NG';
export const TEST_CATEGORY = 'beauty';
export const TEST_ADDRESS = '12 Allen Avenue, Ikeja, Lagos';
export const TEST_CURRENCY = 'NGN';

export interface TestAccount {
  readonly email: string;
  readonly password: string;
  readonly slug: string;
  readonly cookie: string;
  readonly userId: string;
  readonly merchantId: string;
  readonly accessToken: string;
}

export interface StartedSignup {
  readonly email: string;
  readonly password: string;
  readonly name: string;
  readonly slug: string;
  readonly devCode: string;
}

/** Runs step 1 and returns the code, so each test can pause at any step. */
export async function startSignup(
  app: FastifyInstance,
  overrides: Record<string, unknown> = {},
): Promise<StartedSignup> {
  const email = `owner-${randomUUID().slice(0, 8)}@example.com`;
  const generatedSlug = `studio-${randomUUID().slice(0, 8)}`;
  const name = 'Teniola Adebayo';
  const { slug: slugOverride, ...basicOverrides } = overrides;
  const slug = typeof slugOverride === 'string' ? slugOverride : generatedSlug;

  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register/basic',
    headers: { origin: TEST_ORIGIN },
    payload: {
      name,
      email,
      phone: TEST_PHONE,
      country: TEST_COUNTRY,
      password: TEST_PASSWORD,
      ...basicOverrides,
    },
  });

  if (response.statusCode !== 201) {
    throw new Error(`register/basic failed: ${response.statusCode} ${response.body}`);
  }

  return {
    email,
    password: TEST_PASSWORD,
    name,
    slug,
    devCode: response.json().devCode as string,
  };
}

export async function verifySignup(
  app: FastifyInstance,
  email: string,
  code: string,
): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register/verify-otp',
    headers: { origin: TEST_ORIGIN },
    payload: { email, code },
  });

  if (response.statusCode !== 200) {
    throw new Error(`register/verify-otp failed: ${response.statusCode} ${response.body}`);
  }
}

export async function reserveStore(
  app: FastifyInstance,
  signup: Pick<StartedSignup, 'email' | 'slug'>,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register/store',
    headers: { origin: TEST_ORIGIN },
    payload: {
      email: signup.email,
      name: 'Studio Teni',
      slug: signup.slug,
      category: TEST_CATEGORY,
      address: TEST_ADDRESS,
      currency: TEST_CURRENCY,
      ...overrides,
    },
  });

  if (response.statusCode !== 200) {
    throw new Error(`register/store failed: ${response.statusCode} ${response.body}`);
  }
}

export async function finalizeSignup(
  app: FastifyInstance,
  email: string,
): Promise<{ cookie: string; userId: string; merchantId: string; accessToken: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register/finalize',
    headers: { origin: TEST_ORIGIN },
    payload: { email },
  });

  if (response.statusCode !== 201) {
    throw new Error(`register/finalize failed: ${response.statusCode} ${response.body}`);
  }

  const body = response.json();
  return {
    cookie: cookieFrom(response.headers),
    userId: body.user.id,
    merchantId: body.merchant.id,
    accessToken: body.accessToken,
  };
}

export async function createAccount(
  app: FastifyInstance,
  overrides: Record<string, unknown> = {},
): Promise<TestAccount> {
  const signup = await startSignup(app, overrides);
  await verifySignup(app, signup.email, signup.devCode);
  await reserveStore(app, signup);
  const session = await finalizeSignup(app, signup.email);

  return {
    email: signup.email,
    password: signup.password,
    slug: signup.slug,
    cookie: session.cookie,
    userId: session.userId,
    merchantId: session.merchantId,
    accessToken: session.accessToken,
  };
}
