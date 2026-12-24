import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCostPerBooking, computeIntelligenceReport } from './intelligence.ts';
import type { Appointment, Barbershop, ProductItem, Professional, ServiceItem, WeeklySchedule } from '../types/index.ts';

const schedule: WeeklySchedule = {
  '0': { enabled: true, open: '09:00', close: '18:00' },
  '1': { enabled: true, open: '09:00', close: '18:00' },
  '2': { enabled: true, open: '09:00', close: '18:00' },
  '3': { enabled: true, open: '09:00', close: '18:00' },
  '4': { enabled: true, open: '09:00', close: '18:00' },
  '5': { enabled: true, open: '09:00', close: '18:00' },
  '6': { enabled: true, open: '09:00', close: '18:00' },
};

const shop: Barbershop = {
  id: 1,
  ownerId: 1,
  name: 'Studio Teste',
  slug: 'studio-teste',
  description: '',
  logoUrl: null,
  coverUrl: null,
  galleryJson: [],
  accentColor: '#6842FF',
  themeStyle: 'editorial',
  phone: '',
  whatsapp: '',
  email: '',
  instagram: '',
  address: '',
  city: 'SP',
  state: 'SP',
  businessHoursJson: schedule,
  showProducts: true,
  onboardingStep: 4,
  onboardingCompleted: true,
  isDemo: false,
  isPublished: true,
  plan: 'monthly',
  subscriptionStatus: 'active',
  subscriptionExpiresAt: '2027-12-31T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const prof: Professional = {
  id: 10,
  barbershopId: 1,
  name: 'Rafael Costa',
  specialty: 'Fade',
  bio: '',
  phone: '',
  photoUrl: null,
  commissionRate: 50,
  cardFeeRate: 0,
  deductCardFee: false,
  workHoursJson: schedule,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const svc: ServiceItem = {
  id: 1,
  barbershopId: 1,
  name: 'Corte Degradê',
  description: '',
  category: 'Cabelo',
  priceCents: 6500,
  durationMinutes: 40,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

test('calculateCostPerBooking computes monthly and annual metrics accurately', () => {
  const monthly = calculateCostPerBooking({
    professionals: 3,
    cutsPerDayPerProf: 10,
    workingDaysPerMonth: 24,
    averageTicketBRL: 70,
    billing: 'monthly',
  });
  assert.equal(monthly.monthlyAppointments, 720);
  assert.equal(monthly.monthlyGrossBRL, 50400);
  assert.equal(monthly.annualSavingsBRL, 178);
  assert.ok(Math.abs(monthly.costPerAppointmentBRL - 89 / 720) < 0.0001);

  const annual = calculateCostPerBooking({
    professionals: 3,
    cutsPerDayPerProf: 10,
    workingDaysPerMonth: 24,
    averageTicketBRL: 70,
    billing: 'annual',
  });
  assert.ok(annual.costPerAppointmentBRL < monthly.costPerAppointmentBRL);
});

test('computeIntelligenceReport detects low stock, progress and idle slots from real data', () => {
  const now = new Date('2026-12-21T10:00:00');
  const appointments: Appointment[] = [
    {
      id: 1,
      code: 'IB-001',
      barbershopId: 1,
      professionalId: 10,
      serviceId: 1,
      serviceNameSnapshot: 'Corte Degradê',
      priceCentsSnapshot: 6500,
      durationMinutesSnapshot: 40,
      commissionRateSnapshot: 50,
      cardFeeRateSnapshot: 0,
      deductCardFeeSnapshot: false,
      paymentMethod: 'pix',
      clientName: 'Carlos',
      clientWhatsapp: '11999990000',
      clientEmail: null,
      notes: '',
      date: '2026-12-21',
      startMinutes: 540,
      endMinutes: 580,
      status: 'completed',
      source: 'public',
      createdAt: now.toISOString(),
    },
    {
      id: 2,
      code: 'IB-002',
      barbershopId: 1,
      professionalId: 10,
      serviceId: 1,
      serviceNameSnapshot: 'Corte Degradê',
      priceCentsSnapshot: 6500,
      durationMinutesSnapshot: 40,
      commissionRateSnapshot: 50,
      cardFeeRateSnapshot: 0,
      deductCardFeeSnapshot: false,
      paymentMethod: 'pix',
      clientName: 'Bruno',
      clientWhatsapp: '11999990001',
      clientEmail: null,
      notes: '',
      date: '2026-12-21',
      startMinutes: 660,
      endMinutes: 700,
      status: 'pending',
      source: 'public',
      createdAt: now.toISOString(),
    },
  ];
  const products: ProductItem[] = [
    {
      id: 5,
      barbershopId: 1,
      name: 'Pomada Matte',
      category: 'Finalização',
      description: '',
      photoUrl: null,
      priceCents: 5900,
      costCents: 2500,
      stockQuantity: 2,
      minStock: 3,
      isActive: true,
      showOnPublic: true,
      createdAt: now.toISOString(),
    },
  ];

  const report = computeIntelligenceReport({
    barbershop: shop,
    appointments,
    products,
    professionals: [prof],
    services: [svc],
    now,
  });

  assert.equal(report.completedToday, 1);
  assert.equal(report.expectedToday, 2);
  assert.equal(report.progressPercent, 50);
  assert.equal(report.lowStockCount, 1);
  assert.equal(report.topServiceName, 'Corte Degradê');
  assert.ok(report.opportunities.some((o) => o.domain === 'estoque'));
  assert.ok(report.opportunities.some((o) => o.domain === 'agenda'));
  assert.ok(report.opportunities.some((o) => o.domain === 'operacional'));
});
