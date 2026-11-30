import type { OtpPurpose, Prisma, PrismaClient } from '@prisma/client';
import { RateLimitedError, UnauthorizedError } from '../../platform/errors.js';
import { generateOtpCode, hashOtp, verifyOtp } from './tokens.js';

/**
 * OTP lifecycle. Codes are hashed with a server pepper, single-use, bounded by
 * attempts and TTL, and rate limited per email + purpose.
 */

type Db = PrismaClient | Prisma.TransactionClient;

const MINUTE_MS = 60 * 1000;

interface OtpPolicy {
  readonly ttlMinutes: number;
  readonly maxRequests: number;
  readonly windowMs: number;
}

// Signup follows the reference wizard: a 6-digit code valid for 10 minutes,
// issued at most 5 times per 10 minutes for the same email.
const POLICY: Record<OtpPurpose, OtpPolicy> = {
  verify_email: { ttlMinutes: 10, maxRequests: 5, windowMs: 10 * MINUTE_MS },
  login: { ttlMinutes: 10, maxRequests: 3, windowMs: 60 * MINUTE_MS },
  reset_password: { ttlMinutes: 10, maxRequests: 3, windowMs: 60 * MINUTE_MS },
  staff_invite: { ttlMinutes: 72 * 60, maxRequests: 10, windowMs: 60 * MINUTE_MS },
};

export interface IssueOtpInput {
  readonly email: string;
  readonly purpose: OtpPurpose;
  readonly userId?: string | null;
  readonly ip?: string | null;
}

export interface IssuedOtp {
  readonly code: string;
  readonly expiresAt: Date;
  readonly otpId: string;
}

/** Invalidates earlier unconsumed codes for the same email + purpose. */
export async function issueOtp(db: Db, pepper: string, input: IssueOtpInput): Promise<IssuedOtp> {
  const email = input.email.trim().toLowerCase();

  const policy = POLICY[input.purpose];
  const now = new Date();

  const recent = await db.otpCode.count({
    where: {
      email,
      purpose: input.purpose,
      createdAt: { gt: new Date(now.getTime() - policy.windowMs) },
    },
  });
  if (recent >= policy.maxRequests) {
    throw new RateLimitedError('Too many codes requested; try again later');
  }

  await db.otpCode.updateMany({
    where: { email, purpose: input.purpose, consumedAt: null },
    data: { consumedAt: now },
  });

  const code = generateOtpCode();
  const expiresAt = new Date(now.getTime() + policy.ttlMinutes * MINUTE_MS);

  const otp = await db.otpCode.create({
    data: {
      email,
      userId: input.userId ?? null,
      purpose: input.purpose,
      codeHash: hashOtp(code, pepper),
      expiresAt,
      ip: input.ip ?? null,
    },
  });

  return { code, expiresAt, otpId: otp.id };
}

/**
 * Consumes the newest live code. Wrong codes increment attempts; exceeding the
 * limit makes the row unusable even if the right code arrives later.
 */
export async function consumeOtp(
  db: Db,
  pepper: string,
  input: { email: string; purpose: OtpPurpose; code: string },
): Promise<{ id: string; userId: string | null }> {
  const email = input.email.trim().toLowerCase();

  const otp = await db.otpCode.findFirst({
    where: {
      email,
      purpose: input.purpose,
      consumedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!otp || otp.attempts >= otp.maxAttempts) {
    throw new UnauthorizedError('That code is invalid or has expired');
  }

  if (!verifyOtp(input.code, otp.codeHash, pepper)) {
    await db.otpCode.updateMany({
      where: { id: otp.id, attempts: { lt: otp.maxAttempts } },
      data: { attempts: { increment: 1 } },
    });
    throw new UnauthorizedError('That code is invalid or has expired');
  }

  const consumed = await db.otpCode.updateMany({
    where: { id: otp.id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  if (consumed.count !== 1) {
    throw new UnauthorizedError('That code is invalid or has expired');
  }

  return { id: otp.id, userId: otp.userId };
}
