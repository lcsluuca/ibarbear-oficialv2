import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClientSummaries,
  computeCrmDashboard,
  computeTodayOpportunities,
  DEFAULT_CRM_CONFIG,
  normalizePhone,
  renderMessageTemplate,
} from './crm.ts';
import type {
  Appointment,
  Barbershop,
  ClientRecord,
  Professional,
  ServiceItem,
  WeeklySchedule,
} from '../types/index.ts';

const schedule: WeeklySchedule = {
  '0': { enabled: false, open: '09:00', close: '14:00' },
  '1': { enabled: true, open: '09:00', close: '20:00' },
  '2': { enabled: true, open: '09:00', close: '20:00' },
  '3': { enabled: true, open: '09:00', close: '20:00' },
  '4': { enabled: true, open: '09:00', close: '20:00' },
  '5': { enabled: true, open: '09:00', close: '20:00' },
  '6': { enabled: true, open: '09:00', close: '16:00' },
};

const sampleShop: Barbershop = {
  id: 1,
  ownerId: 1,
  name: 'Studio Navalha',
  slug: 'studio-navalha',
  description: '',
  logoUrl: null,
  coverUrl: null,
  galleryJson: [],
  accentColor: '#6842FF',
  themeStyle: 'editorial',
  phone: '11999990000',
  whatsapp: '11999990000',
  email: 'contato@studionavalha.app',
  instagram: '',
  address: 'Rua Oscar Freire, 100',
  city: 'São Paulo',
  state: 'SP',
  businessHoursJson: schedule,
  crmConfigJson: null,
  showProducts: true,
  onboardingStep: 5,
  onboardingCompleted: true,
  isDemo: false,
  isPublished: true,
  plan: 'monthly',
  subscriptionStatus: 'active',
  subscriptionExpiresAt: '2027-01-01T00:00:00.000Z',
  createdAt: '2026-08-01T10:00:00.000Z',
};

const profs: Professional[] = [
  {
    id: 1,
    barbershopId: 1,
    name: 'Rafael Mendes',
    specialty: 'Corte clássico',
    bio: '',
    phone: '11999990001',
    photoUrl: null,
    commissionRate: 50,
    cardFeeRate: 299,
    deductCardFee: true,
    isActive: true,
    workHoursJson: schedule,
    createdAt: '2026-08-01T10:00:00.000Z',
  },
  {
    id: 2,
    barbershopId: 1,
    name: 'Lucas Prado',
    specialty: 'Barboterapia',
    bio: '',
    phone: '11999990002',
    photoUrl: null,
    commissionRate: 50,
    cardFeeRate: 299,
    deductCardFee: true,
    isActive: true,
    workHoursJson: schedule,
    createdAt: '2026-08-01T10:00:00.000Z',
  },
];

const svcs: ServiceItem[] = [
  {
    id: 1,
    barbershopId: 1,
    name: 'Corte Clássico',
    category: 'Cabelo',
    description: '',
    priceCents: 6500,
    durationMinutes: 40,
    isActive: true,
    createdAt: '2026-08-01T10:00:00.000Z',
  },
];

function makeAppt(overrides: Partial<Appointment>): Appointment {
  return {
    id: 1,
    code: 'IB-TEST01',
    barbershopId: 1,
    professionalId: 1,
    serviceId: 1,
    clientId: 1,
    clientName: 'Marcos Lima',
    clientWhatsapp: '11988887777',
    clientEmail: null,
    date: '2026-12-01',
    startMinutes: 600,
    endMinutes: 640,
    priceCentsSnapshot: 6500,
    durationMinutesSnapshot: 40,
    serviceNameSnapshot: 'Corte Clássico',
    commissionRateSnapshot: 50,
    cardFeeRateSnapshot: 299,
    deductCardFeeSnapshot: true,
    paymentMethod: 'pix',
    status: 'completed',
    source: 'public',
    notes: '',
    createdAt: '2026-12-01T09:00:00.000Z',
    ...overrides,
  };
}

test('normalizePhone strips formatting and Brazilian +55 prefix', () => {
  assert.equal(normalizePhone('(11) 98888-7777'), '11988887777');
  assert.equal(normalizePhone('+55 11 98888-7777'), '11988887777');
  assert.equal(normalizePhone('5511988887777'), '11988887777');
  assert.equal(normalizePhone('11988887777'), '11988887777');
});

test('buildClientSummaries calculates frequency, ticket, no_show/canceled exclusion and segments', () => {
  const now = new Date('2026-12-21T10:00:00');
  const clients: ClientRecord[] = [
    {
      id: 1,
      barbershopId: 1,
      name: 'Marcos Lima',
      whatsapp: '(11) 98888-7777',
      normalizedPhone: '11988887777',
      email: 'marcos@test.com',
      birthDate: '1992-12-24',
      photoUrl: null,
      notes: '',
      preferences: '',
      preferredProfessionalId: null,
      appointmentRemindersConsent: true,
      promoConsent: true,
      promoConsentAt: '2026-10-01T10:00:00.000Z',
      promoConsentSource: 'admin',
      promoConsentBy: 1,
      photoConsent: false,
      photoConsentAt: null,
      photoConsentSource: null,
      photoConsentBy: null,
      creditBalanceCents: 0,
      sharedPhoneFlag: false,
      status: 'active',
      tagsJson: [],
      createdAt: '2026-10-01T10:00:00.000Z',
      updatedAt: '2026-12-05T10:00:00.000Z',
    },
    {
      id: 2,
      barbershopId: 1,
      name: 'João Inativo',
      whatsapp: '(11) 97777-6666',
      normalizedPhone: '11977776666',
      email: null,
      birthDate: null,
      photoUrl: null,
      notes: '',
      preferences: '',
      preferredProfessionalId: null,
      appointmentRemindersConsent: true,
      promoConsent: false,
      promoConsentAt: null,
      promoConsentSource: null,
      promoConsentBy: null,
      photoConsent: false,
      photoConsentAt: null,
      photoConsentSource: null,
      photoConsentBy: null,
      creditBalanceCents: 0,
      sharedPhoneFlag: false,
      status: 'active',
      tagsJson: [],
      createdAt: '2026-08-10T10:00:00.000Z',
      updatedAt: '2026-09-01T10:00:00.000Z',
    },
  ];

  const appts: Appointment[] = [
    makeAppt({ id: 1, clientId: 1, date: '2026-10-16', priceCentsSnapshot: 6000, status: 'completed' }),
    makeAppt({ id: 2, clientId: 1, date: '2026-11-05', priceCentsSnapshot: 7000, status: 'completed' }),
    makeAppt({ id: 3, clientId: 1, date: '2026-11-25', priceCentsSnapshot: 8000, status: 'completed' }),
    makeAppt({ id: 4, clientId: 1, date: '2026-12-02', priceCentsSnapshot: 15000, status: 'canceled' }),
    makeAppt({ id: 5, clientId: 1, date: '2026-12-04', priceCentsSnapshot: 15000, status: 'no_show' }),
    makeAppt({ id: 6, clientId: 2, date: '2026-09-01', priceCentsSnapshot: 5000, status: 'completed' }),
  ];

  const summaries = buildClientSummaries({
    clients,
    appointments: appts,
    professionals: profs,
    config: { ...DEFAULT_CRM_CONFIG, returnSoonWindowDays: 5, inactiveDays: 60 },
    now,
  });

  const marcos = summaries.find((c) => c.id === 1)!;
  assert.equal(marcos.completedCount, 3);
  assert.equal(marcos.canceledCount, 1);
  assert.equal(marcos.noShowCount, 1);
  assert.equal(marcos.totalSpentCents, 21000);
  assert.equal(marcos.averageTicketCents, 7000);
  assert.equal(marcos.averageFrequencyDays, 20);
  assert.equal(marcos.daysSinceLastVisit, 26);
  assert.equal(marcos.favoriteProfessionalName, 'Rafael Mendes');
  assert.equal(marcos.segments.includes('recurring'), true);
  assert.equal(marcos.segments.includes('at_risk'), true);
  assert.equal(marcos.segments.includes('birthday'), true);

  const joao = summaries.find((c) => c.id === 2)!;
  assert.equal(joao.segments.includes('inactive'), true);

  const dash = computeCrmDashboard(summaries, now);
  assert.equal(dash.totalClients, 2);
  assert.equal(dash.recurringCount, 1);
  assert.equal(dash.inactiveCount, 1);
  assert.equal(dash.birthdaysThisMonth, 1);
  assert.equal(dash.retentionRate, 50);

  const opps = computeTodayOpportunities({
    summaries,
    barbershop: sampleShop,
    professionals: profs,
    services: svcs,
    appointments: appts,
    now,
  });
  assert.equal(opps.some((o) => o.kind === 'at_risk' && o.clientId === 1), true);
  assert.equal(opps.some((o) => o.kind === 'birthday' && o.clientId === 1), true);
});

test('renderMessageTemplate interpolates client and barbershop variables cleanly', () => {
  const rendered = renderMessageTemplate(
    'Olá, {nome_cliente}! {profissional} na {barbearia} às {horario}. {link_agendamento}',
    {
      nome_cliente: 'Lucas',
      profissional: 'Rafael',
      barbearia: 'Studio Navalha',
      horario: '15:00',
      link_agendamento: 'https://ibarbear.app/b/studio-navalha',
    },
  );
  assert.equal(
    rendered,
    'Olá, Lucas! Rafael na Studio Navalha às 15:00. https://ibarbear.app/b/studio-navalha',
  );
});
