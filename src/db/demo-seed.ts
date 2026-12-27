import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  appointments,
  barbershops,
  DEFAULT_WEEKLY_SCHEDULE,
  products,
  professionals,
  services,
  subscriptionPayments,
  users,
} from './schema.ts';
import { DEMO_IMAGES } from '../utils/media.ts';
import { addDays, toDateKey } from '../utils/scheduling.ts';
import { getDatabaseContext } from '../database/repositories/factory.ts';

export const DEMO_SLUG = 'studio-navalha';
export const DEMO_USER_EMAIL = 'demo@studionavalha.korte.app';

/**
 * Ensures the isolated demonstration barbershop ("Studio Navalha") exists with realistic
 * sample records. Never touches or seeds real customer accounts.
 */
export async function ensureDemoTenant(): Promise<{ userId: number; barbershopId: number }> {
  const ctx = getDatabaseContext();
  if (ctx.provider === 'firestore') {
    return ensureDemoTenantFirestore(ctx);
  }

  const [existingShop] = await db
    .select()
    .from(barbershops)
    .where(eq(barbershops.slug, DEMO_SLUG))
    .limit(1);

  if (existingShop) {
    return { userId: existingShop.ownerId, barbershopId: existingShop.id };
  }

  return await db.transaction(async (tx) => {
    const [existingUser] = await tx
      .select()
      .from(users)
      .where(eq(users.email, DEMO_USER_EMAIL))
      .limit(1);

    let owner = existingUser;
    if (!owner) {
      const [inserted] = await tx
        .insert(users)
        .values({
          uid: 'demo:studio-navalha',
          email: DEMO_USER_EMAIL,
          name: 'Lucas Andrade',
          emailVerified: true,
          role: 'owner',
          avatarUrl: DEMO_IMAGES.barberLucas,
        })
        .returning();
      owner = inserted;
    }

    const now = new Date();
    const expires = new Date(now.getTime() + 18 * 86400000);

    // Enable all days except Sunday for smooth demo scheduling on any weekday/Saturday
    const demoHours = {
      ...DEFAULT_WEEKLY_SCHEDULE,
      '0': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:30', breakEnd: '13:30' },
      '1': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
    };

    const [shop] = await tx
      .insert(barbershops)
      .values({
        ownerId: owner.id,
        name: 'Studio Navalha',
        slug: DEMO_SLUG,
        description:
          'Ambiente de demonstração · Visagismo masculino, cortes de precisão e barboterapia em um espaço contemporâneo em Pinheiros.',
        coverUrl: DEMO_IMAGES.studioCover,
        galleryJson: [DEMO_IMAGES.studioCover, DEMO_IMAGES.studioDetail, DEMO_IMAGES.productCollection],
        accentColor: '#5B45F6',
        themeStyle: 'minimal',
        phone: '(11) 3042-8810',
        whatsapp: '11998427710',
        email: 'contato@studionavalha.exemplo',
        instagram: '@studionavalha',
        address: 'Rua dos Pinheiros, 642 — Conj. 02',
        city: 'São Paulo',
        state: 'SP',
        businessHoursJson: demoHours,
        showProducts: true,
        onboardingStep: 4,
        onboardingCompleted: true,
        isDemo: true,
        isPublished: true,
        plan: 'monthly',
        subscriptionStatus: 'active',
        subscriptionExpiresAt: expires,
      })
      .returning();

    const [lucas, rafael, mateus] = await tx
      .insert(professionals)
      .values([
        {
          barbershopId: shop.id,
          name: 'Lucas Andrade',
          specialty: 'Degradê & Visagismo',
          bio: 'Fundador do Studio Navalha. 10 anos de experiência em cortes de precisão e consultoria de imagem masculina.',
          phone: '(11) 99842-7710',
          photoUrl: DEMO_IMAGES.barberLucas,
          commissionRate: 50,
          cardFeeRate: 250,
          deductCardFee: true,
          workHoursJson: demoHours,
          isActive: true,
        },
        {
          barbershopId: shop.id,
          name: 'Rafael Costa',
          specialty: 'Corte Tesoura & Crop',
          bio: 'Especialista em texturização, fios médios e acabamento natural.',
          phone: '(11) 99714-3320',
          photoUrl: DEMO_IMAGES.barberRafael,
          commissionRate: 45,
          cardFeeRate: 250,
          deductCardFee: false,
          workHoursJson: demoHours,
          isActive: true,
        },
        {
          barbershopId: shop.id,
          name: 'Mateus Oliveira',
          specialty: 'Barboterapia & Skin Fade',
          bio: 'Referência em ritual de toalha quente, modelagem de barba e navalhado.',
          phone: '(11) 99605-4418',
          photoUrl: DEMO_IMAGES.barberMateus,
          commissionRate: 50,
          cardFeeRate: 250,
          deductCardFee: true,
          workHoursJson: demoHours,
          isActive: true,
        },
      ])
      .returning();

    const insertedServices = await tx
      .insert(services)
      .values([
        {
          barbershopId: shop.id,
          name: 'Corte Degradê',
          description: 'Fade limpo com transição suave, lavagem relaxante e finalização com pomada.',
          category: 'Cabelo',
          priceCents: 6500,
          durationMinutes: 40,
          isActive: true,
        },
        {
          barbershopId: shop.id,
          name: 'Corte & Barba Completo',
          description: 'Combo exclusivo com corte personalizado, ritual de toalha quente e hidratação.',
          category: 'Combos',
          priceCents: 11000,
          durationMinutes: 60,
          isActive: true,
        },
        {
          barbershopId: shop.id,
          name: 'Barboterapia',
          description: 'Desenho na navalha, ozônio, óleo essencial de eucalipto e balm pós-barba.',
          category: 'Barba',
          priceCents: 5500,
          durationMinutes: 30,
          isActive: true,
        },
        {
          barbershopId: shop.id,
          name: 'Corte Social na Tesoura',
          description: 'Acabamento clássico feito inteiramente na tesoura com visagismo.',
          category: 'Cabelo',
          priceCents: 7000,
          durationMinutes: 45,
          isActive: true,
        },
        {
          barbershopId: shop.id,
          name: 'Acabamento & Pezinho',
          description: 'Manutenção rápida de contorno e nuca entre cortes.',
          category: 'Acabamento',
          priceCents: 3000,
          durationMinutes: 20,
          isActive: true,
        },
      ])
      .returning();

    await tx.insert(products).values([
      {
        barbershopId: shop.id,
        name: 'Pomada Efeito Matte 80g',
        category: 'Finalização',
        description: 'Fixação média-alta sem brilho e fácil remoção no banho. Ideal para cortes texturizados.',
        photoUrl: DEMO_IMAGES.productCollection,
        priceCents: 5900,
        stockQuantity: 14,
        minStock: 4,
        isActive: true,
        showOnPublic: true,
      },
      {
        barbershopId: shop.id,
        name: 'Óleo Botânico para Barba 30ml',
        category: 'Barba',
        description: 'Blend leve de jojoba, argan e cedro que macia os fios e hidrata a pele.',
        photoUrl: DEMO_IMAGES.productCollection,
        priceCents: 6800,
        stockQuantity: 2,
        minStock: 5,
        isActive: true,
        showOnPublic: true,
      },
      {
        barbershopId: shop.id,
        name: 'Shampoo Detox Carvão 250ml',
        category: 'Cabelo',
        description: 'Limpeza profunda refrescante com mentol natural para uso diário.',
        photoUrl: DEMO_IMAGES.studioDetail,
        priceCents: 5400,
        stockQuantity: 0,
        minStock: 4,
        isActive: true,
        showOnPublic: true,
      },
      {
        barbershopId: shop.id,
        name: 'Balm Modelador Cedro 120ml',
        category: 'Barba',
        description: 'Controla o frizz e acalma a pele após o barbear.',
        photoUrl: DEMO_IMAGES.studioDetail,
        priceCents: 6200,
        stockQuantity: 3,
        minStock: 4,
        isActive: true,
        showOnPublic: true,
      },
    ]);

    const [corteDegrade, combo, barboterapia, tesoura, pezinho] = insertedServices;
    const today = toDateKey(now);
    const makeCode = (idx: number) =>
      `KT-${String(idx).padStart(2, '0')}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const seedAppts = [
      // Today's live timeline
      { d: today, s: 540, p: lucas, svc: corteDegrade, client: 'Gabriel Martins', wa: '11991230001', st: 'completed', pm: 'pix' },
      { d: today, s: 570, p: rafael, svc: barboterapia, client: 'Henrique Souza', wa: '11991230002', st: 'completed', pm: 'credit' },
      { d: today, s: 600, p: lucas, svc: combo, client: 'Bruno Ferreira', wa: '11991230003', st: 'confirmed', pm: 'credit' },
      { d: today, s: 600, p: mateus, svc: corteDegrade, client: 'Thiago Ribeiro', wa: '11991230004', st: 'confirmed', pm: 'pix' },
      { d: today, s: 660, p: rafael, svc: tesoura, client: 'Felipe Rocha', wa: '11991230005', st: 'confirmed', pm: 'debit' },
      { d: today, s: 690, p: mateus, svc: pezinho, client: 'Daniel Almeida', wa: '11991230006', st: 'pending', pm: 'cash' },
      { d: today, s: 810, p: lucas, svc: corteDegrade, client: 'Caio Mendes', wa: '11991230007', st: 'confirmed', pm: 'pix' },
      { d: today, s: 840, p: mateus, svc: combo, client: 'Rodrigo Nunes', wa: '11991230008', st: 'pending', pm: 'credit' },
      { d: today, s: 900, p: rafael, svc: corteDegrade, client: 'Eduardo Lima', wa: '11991230009', st: 'confirmed', pm: 'pix' },
      { d: today, s: 960, p: lucas, svc: barboterapia, client: 'Vinícius Castro', wa: '11991230010', st: 'pending', pm: 'pix' },
      { d: today, s: 1020, p: rafael, svc: combo, client: 'André Carvalho', wa: '11991230011', st: 'canceled', pm: 'pix' },
      // Tomorrow
      { d: addDays(today, 1), s: 570, p: lucas, svc: combo, client: 'Pedro Henrique', wa: '11991230012', st: 'confirmed', pm: 'pix' },
      { d: addDays(today, 1), s: 660, p: mateus, svc: corteDegrade, client: 'Gustavo Dias', wa: '11991230013', st: 'pending', pm: 'credit' },
      { d: addDays(today, 1), s: 840, p: rafael, svc: tesoura, client: 'Leonardo Pinto', wa: '11991230014', st: 'confirmed', pm: 'debit' },
      // Past 12 days for rich interactive charts & commissions comparison
      { d: addDays(today, -1), s: 540, p: lucas, svc: corteDegrade, client: 'Marcelo Teixeira', wa: '11991230015', st: 'completed', pm: 'pix' },
      { d: addDays(today, -1), s: 600, p: rafael, svc: combo, client: 'Diego Barbosa', wa: '11991230016', st: 'completed', pm: 'credit' },
      { d: addDays(today, -1), s: 840, p: mateus, svc: barboterapia, client: 'Fábio Moreira', wa: '11991230017', st: 'completed', pm: 'pix' },
      { d: addDays(today, -1), s: 960, p: lucas, svc: combo, client: 'Igor Vieira', wa: '11991230018', st: 'completed', pm: 'credit' },
      { d: addDays(today, -2), s: 570, p: lucas, svc: corteDegrade, client: 'Renato Araújo', wa: '11991230019', st: 'completed', pm: 'pix' },
      { d: addDays(today, -2), s: 660, p: mateus, svc: combo, client: 'Samuel Cardoso', wa: '11991230020', st: 'completed', pm: 'debit' },
      { d: addDays(today, -2), s: 900, p: rafael, svc: corteDegrade, client: 'Vitor Correia', wa: '11991230021', st: 'completed', pm: 'pix' },
      { d: addDays(today, -3), s: 600, p: lucas, svc: tesoura, client: 'João Pedro', wa: '11991230022', st: 'completed', pm: 'cash' },
      { d: addDays(today, -3), s: 840, p: rafael, svc: corteDegrade, client: 'Matheus Gomes', wa: '11991230023', st: 'completed', pm: 'pix' },
      { d: addDays(today, -3), s: 960, p: mateus, svc: corteDegrade, client: 'Arthur Ramos', wa: '11991230024', st: 'completed', pm: 'credit' },
      { d: addDays(today, -4), s: 540, p: lucas, svc: combo, client: 'Paulo Sérgio', wa: '11991230025', st: 'completed', pm: 'credit' },
      { d: addDays(today, -4), s: 660, p: mateus, svc: barboterapia, client: 'Murilo Duarte', wa: '11991230026', st: 'completed', pm: 'pix' },
      { d: addDays(today, -4), s: 900, p: rafael, svc: combo, client: 'Nicolas Freitas', wa: '11991230027', st: 'completed', pm: 'pix' },
      { d: addDays(today, -5), s: 600, p: lucas, svc: corteDegrade, client: 'Guilherme Lopes', wa: '11991230028', st: 'completed', pm: 'pix' },
      { d: addDays(today, -5), s: 840, p: mateus, svc: corteDegrade, client: 'Danilo Rezende', wa: '11991230029', st: 'completed', pm: 'debit' },
      { d: addDays(today, -6), s: 570, p: rafael, svc: tesoura, client: 'César Augusto', wa: '11991230030', st: 'completed', pm: 'pix' },
      { d: addDays(today, -6), s: 690, p: lucas, svc: combo, client: 'Alex Sandro', wa: '11991230031', st: 'completed', pm: 'credit' },
      { d: addDays(today, -6), s: 900, p: mateus, svc: combo, client: 'Breno Santana', wa: '11991230032', st: 'completed', pm: 'pix' },
      // Previous week for comparison
      { d: addDays(today, -8), s: 600, p: lucas, svc: corteDegrade, client: 'Otávio Silva', wa: '11991230033', st: 'completed', pm: 'pix' },
      { d: addDays(today, -8), s: 840, p: rafael, svc: barboterapia, client: 'Jonas Pereira', wa: '11991230034', st: 'completed', pm: 'pix' },
      { d: addDays(today, -9), s: 600, p: mateus, svc: combo, client: 'Ricardo Moura', wa: '11991230035', st: 'completed', pm: 'credit' },
      { d: addDays(today, -10), s: 660, p: lucas, svc: corteDegrade, client: 'Sandro Batista', wa: '11991230036', st: 'completed', pm: 'pix' },
      { d: addDays(today, -11), s: 900, p: rafael, svc: combo, client: 'Yuri Nogueira', wa: '11991230037', st: 'completed', pm: 'debit' },
      { d: addDays(today, -12), s: 600, p: lucas, svc: tesoura, client: 'Heitor Campos', wa: '11991230038', st: 'completed', pm: 'pix' },
    ];

    await tx.insert(appointments).values(
      seedAppts.map((a, idx) => ({
        code: makeCode(idx + 1),
        barbershopId: shop.id,
        professionalId: a.p.id,
        serviceId: a.svc.id,
        serviceNameSnapshot: a.svc.name,
        priceCentsSnapshot: a.svc.priceCents,
        durationMinutesSnapshot: a.svc.durationMinutes,
        commissionRateSnapshot: a.p.commissionRate,
        cardFeeRateSnapshot: a.p.cardFeeRate,
        deductCardFeeSnapshot: a.p.deductCardFee,
        paymentMethod: a.pm,
        clientName: a.client,
        clientWhatsapp: a.wa,
        clientEmail: null,
        notes: idx === 2 ? 'Prefere navalha na lateral.' : idx === 6 ? 'Primeira visita (indicação).' : '',
        date: a.d,
        startMinutes: a.s,
        endMinutes: a.s + a.svc.durationMinutes,
        status: a.st,
        source: idx % 3 === 0 ? 'admin' : 'public',
      })),
    );

    const lastMonth = new Date(now.getTime() - 12 * 86400000);
    await tx.insert(subscriptionPayments).values([
      {
        barbershopId: shop.id,
        plan: 'monthly',
        amountCents: 8900,
        status: 'approved',
        paymentMethod: 'pix',
        idempotencyKey: `demo-seed-${shop.id}-1`,
        mpPaymentId: `DEMO-MP-${shop.id}-01`,
        paidAt: lastMonth,
        periodStart: lastMonth,
        periodEnd: expires,
      },
      {
        barbershopId: shop.id,
        plan: 'monthly',
        amountCents: 8900,
        status: 'approved',
        paymentMethod: 'credit_card',
        idempotencyKey: `demo-seed-${shop.id}-2`,
        mpPaymentId: `DEMO-MP-${shop.id}-02`,
        paidAt: new Date(lastMonth.getTime() - 30 * 86400000),
        periodStart: new Date(lastMonth.getTime() - 30 * 86400000),
        periodEnd: lastMonth,
      },
    ]);

    return { userId: owner.id, barbershopId: shop.id };
  });
}

type DbCtx = ReturnType<typeof getDatabaseContext>;

async function ensureDemoTenantFirestore(
  ctx: DbCtx,
): Promise<{ userId: number; barbershopId: number }> {
  const existingShop = await ctx.barbershops.findBySlug(DEMO_SLUG);
  if (existingShop) {
    return { userId: existingShop.ownerId, barbershopId: existingShop.id };
  }

  let owner = await ctx.users.findByEmail(DEMO_USER_EMAIL);
  if (!owner) {
    owner = await ctx.users.create({
      uid: 'demo:studio-navalha',
      email: DEMO_USER_EMAIL,
      name: 'Lucas Andrade',
      passwordHash: null,
      emailVerified: true,
      role: 'owner',
      avatarUrl: DEMO_IMAGES.barberLucas,
      tokenVersion: 1,
      failedLoginAttempts: 0,
      lockedUntil: null,
      passwordChangedAt: null,
    });
  }

  const now = new Date();
  const expires = new Date(now.getTime() + 18 * 86400000);
  const demoHours = {
    ...DEFAULT_WEEKLY_SCHEDULE,
    '0': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:30', breakEnd: '13:30' },
    '1': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  };

  const shop = await ctx.barbershops.create({
    ownerId: owner.id,
    name: 'Studio Navalha',
    slug: DEMO_SLUG,
    description:
      'Ambiente de demonstração · Visagismo masculino, cortes de precisão e barboterapia em um espaço contemporâneo em Pinheiros.',
    logoUrl: null,
    coverUrl: DEMO_IMAGES.studioCover,
    galleryJson: [DEMO_IMAGES.studioCover, DEMO_IMAGES.studioDetail, DEMO_IMAGES.productCollection],
    accentColor: '#5B45F6',
    themeStyle: 'minimal',
    phone: '(11) 3042-8810',
    whatsapp: '11998427710',
    email: 'contato@studionavalha.exemplo',
    instagram: '@studionavalha',
    address: 'Rua dos Pinheiros, 642 — Conj. 02',
    city: 'São Paulo',
    state: 'SP',
    timezone: 'America/Sao_Paulo',
    businessHoursJson: demoHours,
    crmConfigJson: null,
    financeConfigJson: null,
    showProducts: true,
    onboardingStep: 4,
    onboardingCompleted: true,
    isDemo: true,
    isSandbox: false,
    sandboxParentShopId: null,
    sandboxLastResetAt: null,
    isPublished: true,
    plan: 'monthly',
    subscriptionStatus: 'active',
    subscriptionExpiresAt: expires,
    mpPreapprovalId: null,
  });

  const lucas = await ctx.professionals.create({
    barbershopId: shop.id,
    name: 'Lucas Andrade',
    displayName: null,
    specialty: 'Degradê & Visagismo',
    bio: 'Fundador do Studio Navalha. 10 anos de experiência em cortes de precisão e consultoria de imagem masculina.',
    phone: '(11) 99842-7710',
    photoUrl: DEMO_IMAGES.barberLucas,
    commissionRate: 50,
    cardFeeRate: 250,
    deductCardFee: true,
    workHoursJson: demoHours,
    isActive: true,
  });
  const rafael = await ctx.professionals.create({
    barbershopId: shop.id,
    name: 'Rafael Costa',
    displayName: null,
    specialty: 'Corte Tesoura & Crop',
    bio: 'Especialista em texturização, fios médios e acabamento natural.',
    phone: '(11) 99714-3320',
    photoUrl: DEMO_IMAGES.barberRafael,
    commissionRate: 45,
    cardFeeRate: 250,
    deductCardFee: false,
    workHoursJson: demoHours,
    isActive: true,
  });
  const mateus = await ctx.professionals.create({
    barbershopId: shop.id,
    name: 'Mateus Oliveira',
    displayName: null,
    specialty: 'Barboterapia & Skin Fade',
    bio: 'Referência em ritual de toalha quente, modelagem de barba e navalhado.',
    phone: '(11) 99605-4418',
    photoUrl: DEMO_IMAGES.barberMateus,
    commissionRate: 50,
    cardFeeRate: 250,
    deductCardFee: true,
    workHoursJson: demoHours,
    isActive: true,
  });

  const corteDegrade = await ctx.services.create({
    barbershopId: shop.id,
    name: 'Corte Degradê',
    description: 'Fade limpo com transição suave, lavagem relaxante e finalização com pomada.',
    category: 'Cabelo',
    priceCents: 6500,
    durationMinutes: 40,
    defaultCommissionRate: null,
    isActive: true,
  });
  const combo = await ctx.services.create({
    barbershopId: shop.id,
    name: 'Corte & Barba Completo',
    description: 'Combo exclusivo com corte personalizado, ritual de toalha quente e hidratação.',
    category: 'Combos',
    priceCents: 11000,
    durationMinutes: 60,
    defaultCommissionRate: null,
    isActive: true,
  });
  const barboterapia = await ctx.services.create({
    barbershopId: shop.id,
    name: 'Barboterapia',
    description: 'Desenho na navalha, ozônio, óleo essencial de eucalipto e balm pós-barba.',
    category: 'Barba',
    priceCents: 5500,
    durationMinutes: 30,
    defaultCommissionRate: null,
    isActive: true,
  });
  const tesoura = await ctx.services.create({
    barbershopId: shop.id,
    name: 'Corte Social na Tesoura',
    description: 'Acabamento clássico feito inteiramente na tesoura com visagismo.',
    category: 'Cabelo',
    priceCents: 7000,
    durationMinutes: 45,
    defaultCommissionRate: null,
    isActive: true,
  });
  const pezinho = await ctx.services.create({
    barbershopId: shop.id,
    name: 'Acabamento & Pezinho',
    description: 'Manutenção rápida de contorno e nuca entre cortes.',
    category: 'Acabamento',
    priceCents: 3000,
    durationMinutes: 20,
    defaultCommissionRate: null,
    isActive: true,
  });

  await Promise.all([
    ctx.products.create({
      barbershopId: shop.id,
      name: 'Pomada Efeito Matte 80g',
      category: 'Finalização',
      description: 'Fixação média-alta sem brilho e fácil remoção no banho. Ideal para cortes texturizados.',
      photoUrl: DEMO_IMAGES.productCollection,
      barcode: null,
      costCents: 0,
      priceCents: 5900,
      stockQuantity: 14,
      minStock: 4,
      isActive: true,
      showOnPublic: true,
    }),
    ctx.products.create({
      barbershopId: shop.id,
      name: 'Óleo Botânico para Barba 30ml',
      category: 'Barba',
      description: 'Blend leve de jojoba, argan e cedro que macia os fios e hidrata a pele.',
      photoUrl: DEMO_IMAGES.productCollection,
      barcode: null,
      costCents: 0,
      priceCents: 6800,
      stockQuantity: 2,
      minStock: 5,
      isActive: true,
      showOnPublic: true,
    }),
    ctx.products.create({
      barbershopId: shop.id,
      name: 'Shampoo Detox Carvão 250ml',
      category: 'Cabelo',
      description: 'Limpeza profunda refrescante com mentol natural para uso diário.',
      photoUrl: DEMO_IMAGES.studioDetail,
      barcode: null,
      costCents: 0,
      priceCents: 5400,
      stockQuantity: 0,
      minStock: 4,
      isActive: true,
      showOnPublic: true,
    }),
    ctx.products.create({
      barbershopId: shop.id,
      name: 'Balm Modelador Cedro 120ml',
      category: 'Barba',
      description: 'Controla o frizz e acalma a pele após o barbear.',
      photoUrl: DEMO_IMAGES.studioDetail,
      barcode: null,
      costCents: 0,
      priceCents: 6200,
      stockQuantity: 3,
      minStock: 4,
      isActive: true,
      showOnPublic: true,
    }),
  ]);

  const today = toDateKey(now);
  const seedAppts = [
    { d: today, s: 540, p: lucas, svc: corteDegrade, client: 'Gabriel Martins', wa: '11991230001', st: 'completed', pm: 'pix' },
    { d: today, s: 570, p: rafael, svc: barboterapia, client: 'Henrique Souza', wa: '11991230002', st: 'completed', pm: 'credit' },
    { d: today, s: 600, p: lucas, svc: combo, client: 'Bruno Ferreira', wa: '11991230003', st: 'confirmed', pm: 'credit' },
    { d: today, s: 600, p: mateus, svc: corteDegrade, client: 'Thiago Ribeiro', wa: '11991230004', st: 'confirmed', pm: 'pix' },
    { d: today, s: 660, p: rafael, svc: tesoura, client: 'Felipe Rocha', wa: '11991230005', st: 'confirmed', pm: 'debit' },
    { d: today, s: 690, p: mateus, svc: pezinho, client: 'Daniel Almeida', wa: '11991230006', st: 'pending', pm: 'cash' },
    { d: today, s: 810, p: lucas, svc: corteDegrade, client: 'Caio Mendes', wa: '11991230007', st: 'confirmed', pm: 'pix' },
    { d: today, s: 840, p: mateus, svc: combo, client: 'Rodrigo Nunes', wa: '11991230008', st: 'pending', pm: 'credit' },
    { d: today, s: 900, p: rafael, svc: corteDegrade, client: 'Eduardo Lima', wa: '11991230009', st: 'confirmed', pm: 'pix' },
    { d: today, s: 960, p: lucas, svc: barboterapia, client: 'Vinícius Castro', wa: '11991230010', st: 'pending', pm: 'pix' },
    { d: today, s: 1020, p: rafael, svc: combo, client: 'André Carvalho', wa: '11991230011', st: 'canceled', pm: 'pix' },
    { d: addDays(today, 1), s: 570, p: lucas, svc: combo, client: 'Pedro Henrique', wa: '11991230012', st: 'confirmed', pm: 'pix' },
    { d: addDays(today, 1), s: 660, p: mateus, svc: corteDegrade, client: 'Gustavo Dias', wa: '11991230013', st: 'pending', pm: 'credit' },
    { d: addDays(today, 1), s: 840, p: rafael, svc: tesoura, client: 'Leonardo Pinto', wa: '11991230014', st: 'confirmed', pm: 'debit' },
    { d: addDays(today, -1), s: 540, p: lucas, svc: corteDegrade, client: 'Marcelo Teixeira', wa: '11991230015', st: 'completed', pm: 'pix' },
    { d: addDays(today, -1), s: 600, p: rafael, svc: combo, client: 'Diego Barbosa', wa: '11991230016', st: 'completed', pm: 'credit' },
    { d: addDays(today, -1), s: 840, p: mateus, svc: barboterapia, client: 'Fábio Moreira', wa: '11991230017', st: 'completed', pm: 'pix' },
    { d: addDays(today, -1), s: 960, p: lucas, svc: combo, client: 'Igor Vieira', wa: '11991230018', st: 'completed', pm: 'credit' },
    { d: addDays(today, -2), s: 570, p: lucas, svc: corteDegrade, client: 'Renato Araújo', wa: '11991230019', st: 'completed', pm: 'pix' },
    { d: addDays(today, -2), s: 660, p: mateus, svc: combo, client: 'Samuel Cardoso', wa: '11991230020', st: 'completed', pm: 'debit' },
    { d: addDays(today, -2), s: 900, p: rafael, svc: corteDegrade, client: 'Vitor Correia', wa: '11991230021', st: 'completed', pm: 'pix' },
    { d: addDays(today, -3), s: 600, p: lucas, svc: tesoura, client: 'João Pedro', wa: '11991230022', st: 'completed', pm: 'cash' },
    { d: addDays(today, -3), s: 840, p: rafael, svc: corteDegrade, client: 'Matheus Gomes', wa: '11991230023', st: 'completed', pm: 'pix' },
    { d: addDays(today, -3), s: 960, p: mateus, svc: corteDegrade, client: 'Arthur Ramos', wa: '11991230024', st: 'completed', pm: 'credit' },
    { d: addDays(today, -4), s: 540, p: lucas, svc: combo, client: 'Paulo Sérgio', wa: '11991230025', st: 'completed', pm: 'credit' },
    { d: addDays(today, -4), s: 660, p: mateus, svc: barboterapia, client: 'Murilo Duarte', wa: '11991230026', st: 'completed', pm: 'pix' },
    { d: addDays(today, -4), s: 900, p: rafael, svc: combo, client: 'Nicolas Freitas', wa: '11991230027', st: 'completed', pm: 'pix' },
    { d: addDays(today, -5), s: 600, p: lucas, svc: corteDegrade, client: 'Guilherme Lopes', wa: '11991230028', st: 'completed', pm: 'pix' },
    { d: addDays(today, -5), s: 840, p: mateus, svc: corteDegrade, client: 'Danilo Rezende', wa: '11991230029', st: 'completed', pm: 'debit' },
    { d: addDays(today, -6), s: 570, p: rafael, svc: tesoura, client: 'César Augusto', wa: '11991230030', st: 'completed', pm: 'pix' },
    { d: addDays(today, -6), s: 690, p: lucas, svc: combo, client: 'Alex Sandro', wa: '11991230031', st: 'completed', pm: 'credit' },
    { d: addDays(today, -6), s: 900, p: mateus, svc: combo, client: 'Breno Santana', wa: '11991230032', st: 'completed', pm: 'pix' },
    { d: addDays(today, -8), s: 600, p: lucas, svc: corteDegrade, client: 'Otávio Silva', wa: '11991230033', st: 'completed', pm: 'pix' },
    { d: addDays(today, -8), s: 840, p: rafael, svc: barboterapia, client: 'Jonas Pereira', wa: '11991230034', st: 'completed', pm: 'pix' },
    { d: addDays(today, -9), s: 600, p: mateus, svc: combo, client: 'Ricardo Moura', wa: '11991230035', st: 'completed', pm: 'credit' },
    { d: addDays(today, -10), s: 660, p: lucas, svc: corteDegrade, client: 'Sandro Batista', wa: '11991230036', st: 'completed', pm: 'pix' },
    { d: addDays(today, -11), s: 900, p: rafael, svc: combo, client: 'Yuri Nogueira', wa: '11991230037', st: 'completed', pm: 'debit' },
    { d: addDays(today, -12), s: 600, p: lucas, svc: tesoura, client: 'Heitor Campos', wa: '11991230038', st: 'completed', pm: 'pix' },
  ];

  for (let idx = 0; idx < seedAppts.length; idx++) {
    const a = seedAppts[idx];
    await ctx.appointments.createAtomic({
      barbershopId: shop.id,
      professionalId: a.p.id,
      serviceId: a.svc.id,
      date: a.d,
      startMinutes: a.s,
      endMinutes: a.s + a.svc.durationMinutes,
      allowOverlapCheck: false,
      payload: {
        barbershopId: shop.id,
        professionalId: a.p.id,
        serviceId: a.svc.id,
        clientId: null,
        serviceNameSnapshot: a.svc.name,
        priceCentsSnapshot: a.svc.priceCents,
        durationMinutesSnapshot: a.svc.durationMinutes,
        commissionRateSnapshot: a.p.commissionRate,
        cardFeeRateSnapshot: a.p.cardFeeRate,
        deductCardFeeSnapshot: a.p.deductCardFee,
        paymentMethod: a.pm,
        paymentStatus: a.st === 'completed' ? 'paid' : 'unpaid',
        clientName: a.client,
        clientWhatsapp: a.wa,
        clientEmail: null,
        notes: idx === 2 ? 'Prefere navalha na lateral.' : idx === 6 ? 'Primeira visita (indicação).' : '',
        date: a.d,
        startMinutes: a.s,
        endMinutes: a.s + a.svc.durationMinutes,
        originalDate: null,
        originalStartMinutes: null,
        effectiveDate: null,
        effectiveStartMinutes: null,
        effectiveCompletedAt: null,
        anticipatedByUserId: null,
        anticipationReason: null,
        status: a.st as 'pending' | 'confirmed' | 'completed' | 'canceled',
        source: idx % 3 === 0 ? 'admin' : 'public',
      },
    });
  }

  const lastMonth = new Date(now.getTime() - 12 * 86400000);
  await Promise.all([
    ctx.subscriptions.createPaymentIntent({
      barbershopId: shop.id,
      plan: 'monthly',
      amountCents: 8900,
      status: 'approved',
      paymentMethod: 'pix',
      idempotencyKey: `demo-seed-${shop.id}-1`,
      mpPaymentId: `DEMO-MP-${shop.id}-01`,
      mpPreferenceId: null,
      checkoutUrl: null,
      paidAt: lastMonth,
      periodStart: lastMonth,
      periodEnd: expires,
    }),
    ctx.subscriptions.createPaymentIntent({
      barbershopId: shop.id,
      plan: 'monthly',
      amountCents: 8900,
      status: 'approved',
      paymentMethod: 'credit_card',
      idempotencyKey: `demo-seed-${shop.id}-2`,
      mpPaymentId: `DEMO-MP-${shop.id}-02`,
      mpPreferenceId: null,
      checkoutUrl: null,
      paidAt: new Date(lastMonth.getTime() - 30 * 86400000),
      periodStart: new Date(lastMonth.getTime() - 30 * 86400000),
      periodEnd: lastMonth,
    }),
  ]);

  return { userId: owner.id, barbershopId: shop.id };
}

