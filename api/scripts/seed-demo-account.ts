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

  const serviceSeeds = [
    {
      name: 'Signature Haircut & Beard Trim',
      description: 'Consultation, precision cut, beard sculpting, and a hot towel finish.',
      durationMinutes: 45,
      bufferMinutes: 15,
      priceKobo: 10_000_00,
      depositKobo: 2_000_00,
      sortOrder: 1,
    },
    {
      name: 'Executive Low Taper Fade',
      description: 'Low skin taper, razor edge lineup, and hair conditioning oil.',
      durationMinutes: 35,
      bufferMinutes: 10,
      priceKobo: 8_000_00,
      depositKobo: 2_000_00,
      sortOrder: 2,
    },
    {
      name: 'Studio Portrait Session',
      description: 'One-hour studio session, two outfits, and five retouched master images.',
      durationMinutes: 60,
      bufferMinutes: 15,
      priceKobo: 45_000_00,
      depositKobo: 15_000_00,
      sortOrder: 3,
    },
    {
      name: 'Corporate Headshots Package',
      description: 'Mobile studio setup for 18 executive staff on-location.',
      durationMinutes: 180,
      bufferMinutes: 30,
      priceKobo: 350_000_00,
      depositKobo: 140_000_00,
      sortOrder: 4,
    },
  ];

  const serviceIds = new Map<string, string>();
  for (const seed of serviceSeeds) {
    const existingService = await prisma.service.findFirst({
      where: { merchantId: merchant.id, name: seed.name, deletedAt: null },
      select: { id: true },
    });
    const service = existingService
      ? await prisma.service.update({
          where: { id: existingService.id },
          data: { ...seed, status: 'active', deletedAt: null },
        })
      : await prisma.service.create({ data: { merchantId: merchant.id, ...seed } });
    serviceIds.set(seed.name, service.id);
  }

  const at = (days: number, hour: number): Date => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(hour, 0, 0, 0);
    return date;
  };

  const bookingSeeds = [
    {
      reference: 'DEMO-1001',
      clientName: 'Tobi Adebayo',
      clientPhone: '+2348023456789',
      serviceName: 'Signature Haircut & Beard Trim',
      startsAt: at(1, 10),
      source: 'online',
      notes: 'Skin fade on the sides and a light beard line trim.',
    },
    {
      reference: 'DEMO-1002',
      clientName: 'Babatunde Ojo',
      clientPhone: '+2348039987766',
      serviceName: 'Executive Low Taper Fade',
      startsAt: at(2, 14),
      source: 'walk_in',
      notes: 'Regular client, prefers the second chair.',
    },
    {
      reference: 'DEMO-1003',
      clientName: 'Kemi Adeleke',
      clientPhone: '+2348031112233',
      serviceName: 'Corporate Headshots Package',
      startsAt: at(5, 11),
      source: 'online',
      notes: 'Horizon Capital team shoot, 18 staff members.',
    },
  ] as const;

  for (const seed of bookingSeeds) {
    const serviceSeed = serviceSeeds.find((item) => item.name === seed.serviceName);
    const serviceId = serviceIds.get(seed.serviceName);
    if (!serviceSeed || !serviceId) continue;

    const endsAt = new Date(
      seed.startsAt.getTime() + (serviceSeed.durationMinutes + serviceSeed.bufferMinutes) * 60_000,
    );
    const booking = await prisma.booking.upsert({
      where: { reference: seed.reference },
      create: {
        merchantId: merchant.id,
        serviceId,
        staffId: user.id,
        resourceId: user.id,
        reference: seed.reference,
        clientName: seed.clientName,
        clientPhone: seed.clientPhone,
        notes: seed.notes,
        startsAt: seed.startsAt,
        endsAt,
        status: 'confirmed',
        source: seed.source,
        priceKobo: BigInt(serviceSeed.priceKobo),
        depositKobo: BigInt(serviceSeed.depositKobo),
      },
      update: {
        serviceId,
        staffId: user.id,
        resourceId: user.id,
        clientName: seed.clientName,
        clientPhone: seed.clientPhone,
        notes: seed.notes,
        startsAt: seed.startsAt,
        endsAt,
        status: 'confirmed',
        source: seed.source,
        priceKobo: BigInt(serviceSeed.priceKobo),
        depositKobo: BigInt(serviceSeed.depositKobo),
      },
    });

    await prisma.resourceAllocation.upsert({
      where: { bookingId: booking.id },
      create: {
        merchantId: merchant.id,
        resourceId: user.id,
        kind: 'booking',
        bookingId: booking.id,
        startsAt: booking.startsAt,
        endsAt: booking.endsAt,
      },
      update: { startsAt: booking.startsAt, endsAt: booking.endsAt },
    });
  }

  const invoiceSeeds = [
    {
      number: 1,
      kind: 'full' as const,
      status: 'paid' as const,
      amountKobo: 350_000_00,
      paidKobo: 350_000_00,
      clientName: 'Kemi Adeleke (Horizon Capital)',
      description: '18 Staff Corporate Headshots',
      issuedAt: new Date(now.getTime() - 2 * 24 * 60 * 60_000),
      paidAt: now,
    },
    {
      number: 2,
      kind: 'balance' as const,
      status: 'open' as const,
      amountKobo: 8_000_00,
      paidKobo: 2_000_00,
      clientName: 'Tobi Adebayo',
      description: 'Executive Low Taper Fade',
      issuedAt: now,
      paidAt: null,
    },
  ];

  for (const seed of invoiceSeeds) {
    await prisma.invoice.upsert({
      where: { merchantId_number: { merchantId: merchant.id, number: seed.number } },
      create: {
        merchantId: merchant.id,
        kind: seed.kind,
        status: seed.status,
        number: seed.number,
        currency: 'NGN',
        amountKobo: BigInt(seed.amountKobo),
        paidKobo: BigInt(seed.paidKobo),
        clientName: seed.clientName,
        description: seed.description,
        dueAt: new Date(now.getTime() + 7 * 24 * 60 * 60_000),
        issuedAt: seed.issuedAt,
        paidAt: seed.paidAt,
      },
      update: {
        kind: seed.kind,
        status: seed.status,
        currency: 'NGN',
        amountKobo: BigInt(seed.amountKobo),
        paidKobo: BigInt(seed.paidKobo),
        clientName: seed.clientName,
        description: seed.description,
        issuedAt: seed.issuedAt,
        paidAt: seed.paidAt,
        voidedAt: null,
      },
    });
  }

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
