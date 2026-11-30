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

  const portfolioSeeds = [
    {
      title: 'Executive Low Taper Transformation',
      caption: 'Clean low taper with a sharp lineup.',
      imageUrl: 'https://images.unsplash.com/photo-1622286342621-4bd786c2447c?w=600&h=400&fit=crop',
      serviceName: 'Executive Low Taper Fade',
      isCover: true,
      sortOrder: 1,
    },
    {
      title: 'Signature Fade & Beard Care',
      caption: 'Signature cut finished with beard sculpting.',
      imageUrl: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?w=600&h=400&fit=crop',
      serviceName: 'Signature Haircut & Beard Trim',
      isCover: false,
      sortOrder: 2,
    },
    {
      title: 'Executive Studio Portrait',
      caption: 'Corporate portrait from a studio session.',
      imageUrl: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=600&h=400&fit=crop',
      serviceName: 'Studio Portrait Session',
      isCover: false,
      sortOrder: 3,
    },
  ];

  for (const seed of portfolioSeeds) {
    const existing = await prisma.portfolioItem.findFirst({
      where: { merchantId: merchant.id, title: seed.title, deletedAt: null },
      select: { id: true },
    });
    const data = {
      title: seed.title,
      caption: seed.caption,
      imageUrl: seed.imageUrl,
      serviceId: serviceIds.get(seed.serviceName) ?? null,
      isCover: seed.isCover,
      sortOrder: seed.sortOrder,
    };
    if (existing) {
      await prisma.portfolioItem.update({ where: { id: existing.id }, data });
    } else {
      await prisma.portfolioItem.create({ data: { merchantId: merchant.id, ...data } });
    }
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
        cancelledAt: null,
        cancelReason: null,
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
    const invoice = await prisma.invoice.upsert({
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

    if (seed.number === 1) {
      await prisma.payment.upsert({
        where: { reference: 'DEMO-HORIZON-HEADSHOTS' },
        create: {
          merchantId: merchant.id,
          invoiceId: invoice.id,
          provider: 'paystack',
          settlementMode: 'platform',
          reference: 'DEMO-HORIZON-HEADSHOTS',
          amountKobo: BigInt(seed.paidKobo),
          status: 'succeeded',
          channel: 'card',
          paidAt: now,
        },
        update: {
          invoiceId: invoice.id,
          amountKobo: BigInt(seed.paidKobo),
          status: 'succeeded',
          channel: 'card',
          paidAt: now,
        },
      });
    }
  }

  const conversationSeeds = [
    {
      channel: 'whatsapp' as const,
      contactName: 'Chuka Nnamdi',
      contactPhone: '+2348091123344',
      status: 'pending' as const,
      unread: 1,
      messages: [
        {
          direction: 'inbound' as const,
          author: 'customer' as const,
          body: 'Hi, can I come around 4 for a haircut and beard? How much?',
          minutesAgo: 12,
        },
      ],
    },
    {
      channel: 'email' as const,
      contactName: 'Kemi Adeleke (Horizon Capital)',
      contactEmail: 'kemi.adeleke@horizoncap.ng',
      subject: 'Corporate headshots for 18 staff',
      status: 'pending' as const,
      unread: 2,
      messages: [
        {
          direction: 'inbound' as const,
          author: 'customer' as const,
          body: 'We need headshots for 18 staff at our Victoria Island office. Can you send a quote?',
          minutesAgo: 45,
        },
        {
          direction: 'inbound' as const,
          author: 'customer' as const,
          body: 'Also, would you be able to set up at our office on a Thursday?',
          minutesAgo: 28,
        },
      ],
    },
    {
      channel: 'whatsapp' as const,
      contactName: 'Babatunde Ojo',
      contactPhone: '+2348039987766',
      status: 'open' as const,
      unread: 0,
      messages: [
        {
          direction: 'inbound' as const,
          author: 'customer' as const,
          body: "I'm stuck in traffic on Third Mainland, can we shift my 1:00 PM to 2:30 PM?",
          minutesAgo: 120,
        },
        {
          direction: 'outbound' as const,
          author: 'merchant' as const,
          body: "No problem Babatunde. We've moved you to 2:30 PM today. Drive safe.",
          minutesAgo: 110,
        },
      ],
    },
    {
      channel: 'instagram' as const,
      contactName: 'Adaeze Obi',
      contactHandle: '@adaeze_obi',
      status: 'closed' as const,
      unread: 0,
      messages: [
        {
          direction: 'inbound' as const,
          author: 'customer' as const,
          body: 'What time do you close on Friday and where are you located?',
          minutesAgo: 24 * 60,
        },
        {
          direction: 'outbound' as const,
          author: 'merchant' as const,
          body: 'We are open until 7 PM on Friday. Studio Teni is at 14 Bishop Oluwole St, Victoria Island.',
          minutesAgo: 23 * 60,
        },
      ],
    },
    {
      channel: 'agent' as const,
      contactName: 'Vela Assistant',
      status: 'open' as const,
      unread: 0,
      messages: [
        {
          direction: 'outbound' as const,
          author: 'merchant' as const,
          body: 'What should I focus on today?',
          minutesAgo: 90,
        },
        {
          direction: 'outbound' as const,
          author: 'agent' as const,
          body: 'You have two conversations waiting for a reply and three upcoming bookings. Start with the Horizon Capital quote request in your inbox.',
          minutesAgo: 89,
        },
      ],
    },
  ];

  for (const seed of conversationSeeds) {
    const existing = await prisma.conversation.findFirst({
      where: {
        merchantId: merchant.id,
        channel: seed.channel,
        contactName: seed.contactName,
      },
      select: { id: true },
    });

    const data = {
      channel: seed.channel,
      contactName: seed.contactName,
      contactPhone: 'contactPhone' in seed ? seed.contactPhone : null,
      contactEmail: 'contactEmail' in seed ? seed.contactEmail : null,
      contactHandle: 'contactHandle' in seed ? seed.contactHandle : null,
      subject: 'subject' in seed ? seed.subject : null,
      status: seed.status,
      unreadCount: seed.unread,
    };

    const conversation = existing
      ? await prisma.conversation.update({ where: { id: existing.id }, data })
      : await prisma.conversation.create({ data: { merchantId: merchant.id, ...data } });

    await prisma.message.deleteMany({ where: { conversationId: conversation.id } });
    for (const message of seed.messages) {
      await prisma.message.create({
        data: {
          merchantId: merchant.id,
          conversationId: conversation.id,
          direction: message.direction,
          author: message.author,
          body: message.body,
          status: message.direction === 'inbound' ? 'received' : 'sent',
          createdAt: new Date(now.getTime() - message.minutesAgo * 60_000),
        },
      });
    }

    const last = seed.messages[seed.messages.length - 1];
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: new Date(now.getTime() - (last?.minutesAgo ?? 0) * 60_000) },
    });
  }

  await prisma.notification.deleteMany({ where: { merchantId: merchant.id } });
  const notificationSeeds = [
    {
      type: 'booking',
      title: 'New booking · Chuka Nnamdi',
      body: 'Signature Haircut & Beard Trim · today 4:15 PM',
      href: '/dashboard#bookings',
      minutesAgo: 25,
      read: false,
    },
    {
      type: 'payment',
      title: 'Payment received · VL-DEMO01',
      body: '₦2,000 deposit confirmed through card.',
      href: '/dashboard#money',
      minutesAgo: 180,
      read: true,
    },
    {
      type: 'staff',
      title: 'Ada Okafor was invited to the workspace',
      body: 'They will sign in as Front desk.',
      href: '/dashboard#staff',
      minutesAgo: 120,
      read: false,
    },
  ];

  for (const seed of notificationSeeds) {
    await prisma.notification.create({
      data: {
        merchantId: merchant.id,
        type: seed.type,
        title: seed.title,
        body: seed.body,
        href: seed.href,
        readAt: seed.read ? new Date(now.getTime() - seed.minutesAgo * 60_000) : null,
        createdAt: new Date(now.getTime() - seed.minutesAgo * 60_000),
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
      `  Inbox:    ${conversationSeeds.length} conversations`,
      `  In-app:   ${notificationSeeds.length} notifications`,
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
