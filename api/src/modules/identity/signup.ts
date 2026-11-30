import type { Prisma, PrismaClient } from '@prisma/client';
import { ConflictError, ValidationError } from '../../platform/errors.js';
import { isReservedSlug, isValidSlug } from '../../shared/slug.js';

/**
 * Signup wizard state.
 *
 * The reference implementation stores an unverified TempUser in auth-service
 * and reserves the store slug in store-service. The monolith keeps both in one
 * database but in separate tables: nothing is written to `users` or
 * `merchants` until finalize commits, and `slug_reservations` is the single
 * claim shared by pending signups and live stores.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/** Unfinished signups expire after seven days. */
export const SIGNUP_TTL_DAYS = 7;

export type SignupStep = 'verify_otp' | 'store' | 'finalize';

export interface SignupState {
  readonly emailVerifiedAt: Date | null;
  readonly storeSlug: string | null;
}

/** The next action a returning client must take. */
export function signupStep(signup: SignupState): SignupStep {
  if (!signup.emailVerifiedAt) return 'verify_otp';
  if (!signup.storeSlug) return 'store';
  return 'finalize';
}

/**
 * Removes abandoned signups and the claims they were holding. Called before a
 * new basic step so an expired attempt never blocks a fresh one.
 */
export async function purgeExpiredSignups(db: Db, now: Date = new Date()): Promise<number> {
  const removed = await db.signupAttempt.deleteMany({ where: { expiresAt: { lte: now } } });
  // Rows without an owner should not exist (a CHECK enforces it), but clearing
  // them is harmless and keeps the table from accumulating claims.
  await db.slugReservation.deleteMany({ where: { signupId: null, merchantId: null } });
  await db.slugReservation.deleteMany({
    where: { merchantId: null, expiresAt: { lte: now } },
  });
  return removed.count;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

/**
 * Claims `slug` for one pending signup. The reservation row's primary key is
 * what makes this race-safe: two wizards submitting the same name cannot both
 * commit, regardless of which one checked first.
 */
export async function reserveStoreSlug(
  tx: Prisma.TransactionClient,
  input: {
    readonly signupId: string;
    readonly slug: string;
    readonly expiresAt: Date;
    readonly now?: Date;
  },
): Promise<void> {
  const { signupId, slug, expiresAt } = input;
  const now = input.now ?? new Date();

  if (!isValidSlug(slug)) {
    throw new ValidationError('Store URL must be 3-63 lowercase letters, numbers, or hyphens');
  }
  if (isReservedSlug(slug)) {
    throw new ConflictError('That store URL is reserved. Choose another one.');
  }

  const liveStore = await tx.merchant.findUnique({ where: { slug }, select: { id: true } });
  if (liveStore) {
    throw new ConflictError('That store URL is already taken');
  }

  // A claim whose signup expired is no longer a claim.
  await tx.slugReservation.deleteMany({
    where: { slug, merchantId: null, expiresAt: { lte: now } },
  });

  const held = await tx.slugReservation.findUnique({ where: { slug } });
  if (held) {
    // Never take a claim from another signup. An upsert here would silently
    // reassign the row when the other transaction wins the insert race.
    if (held.signupId !== signupId) {
      throw new ConflictError('That store URL is already reserved');
    }
    await tx.slugReservation.update({ where: { slug }, data: { expiresAt } });
    return;
  }

  // Re-submitting the step may change the chosen name; release the old claim
  // in the same transaction so it cannot leak.
  await tx.slugReservation.deleteMany({ where: { signupId, slug: { not: slug } } });

  try {
    // Insert-only: the primary key picks exactly one winner when two wizards
    // submit the same slug at the same time.
    await tx.slugReservation.create({ data: { slug, signupId, expiresAt } });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('That store URL is already reserved');
    }
    throw error;
  }
}
