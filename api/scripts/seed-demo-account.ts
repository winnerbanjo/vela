import argon2 from 'argon2';
import { PrismaClient } from '@prisma/client';
import { dispatchOutbox } from '../src/modules/onboarding/outbox.js';

/**
 * Seeds a ready-to-use local account for dashboard and sign-in checks.
 *
 * Idempotent: re-running refreshes the password and profile, keeps the same
 * merchant, and re-runs store provisioning (which is itself idempotent).
 *
 *   cd api && npx tsx --env-file-if-exists=.env scripts/seed-demo-account.ts
 */

const prisma = new PrismaClient();

const email = (process.env.DEMO_EMAIL ?? 'demo@vela.ng').toLowerCase();
const password = process.env.DEMO_PASSWORD ?? 'VelaDemo2026!';
const slug = process.env.DEMO_SLUG ?? 'studio-teni-demo';
const name = process.env.DEMO_NAME ?? 'Studio Teni';

async function main(): Promise<void> {
  const now = new Date();
  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65_536,
    timeCost: 3,
    parallelism: 1,
  });

  const merchant = await prisma.merchant.upsert({
    where: { slug },
    create: {
      name,
      slug,
      trade: 'barber',
      bio: 'Clean studio space for precision haircuts, low-taper fades, and executive portraits.',
      location: '14 Bishop Oluwole St, Victoria Island, Lagos',
      phone: '+2348031234567',
      contactEmail: email,
      currency: 'NGN',
      status: 'active',
      publishedAt: now,
      hasUnpublishedChanges: false,
    },
    update: {
      name,
      trade: 'barber',
      location: '14 Bishop Oluwole St, Victoria Island, Lagos',
      phone: '+2348031234567',
      contactEmail: email,
      currency: 'NGN',
      status: 'active',
      publishedAt: now,
      hasUnpublishedChanges: false,
      deletedAt: null,
    },
  });

  const existing = await prisma.user.findFirst({
    where: { email, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });

  const user = existing
    ? await prisma.user.update({
        where: { id: existing.id },
        data: {
          merchantId: merchant.id,
          name: 'Teniola Adebayo',
          phone: '+2348031234567',
          role: 'owner',
          status: 'active',
          passwordHash,
          emailVerifiedAt: now,
          deletedAt: null,
        },
      })
    : await prisma.user.create({
        data: {
          merchantId: merchant.id,
          email,
          name: 'Teniola Adebayo',
          phone: '+2348031234567',
          role: 'owner',
          status: 'active',
          passwordHash,
          emailVerifiedAt: now,
        },
      });

  await prisma.slugReservation.upsert({
    where: { slug },
    create: { slug, merchantId: merchant.id },
    update: { signupId: null, merchantId: merchant.id, expiresAt: null },
  });

  await prisma.outboxEvent.upsert({
    where: {
      topic_aggregateId: { topic: 'store.created', aggregateId: merchant.id },
    },
    create: {
      topic: 'store.created',
      aggregateId: merchant.id,
      payload: { merchantId: merchant.id, ownerId: user.id, name, slug },
    },
    update: {
      status: 'pending',
      availableAt: new Date(),
      processedAt: null,
      lastError: null,
    },
  });

  const dispatched = await dispatchOutbox(prisma);
  const provisioned = await prisma.merchant.findUnique({
    where: { id: merchant.id },
    select: { provisionedAt: true },
  });

  process.stdout.write(
    [
      '',
      'Demo account ready',
      `  Login:    http://localhost:3030/login`,
      `  Email:    ${email}`,
      `  Password: ${password}`,
      `  Store:    ${merchant.name} (${merchant.slug})`,
      `  Status:   ${user.status}, email verified`,
      `  Provisioned: ${provisioned?.provisionedAt ? 'yes' : 'no'}`,
      `  Outbox:   ${dispatched.processed} processed, ${dispatched.retried} retried, ${dispatched.failed} failed`,
      '',
    ].join('\n'),
  );
}

void main()
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'Seed failed'}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
