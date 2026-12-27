/**
 * Canonical Firestore data model registry for iBarbear Studio 4.0.0-beta.9.
 *
 * Pure static metadata only — NEVER creates empty or fictitious documents in Firestore.
 * Preserves existing repository paths (`activePath`) while explicitly documenting
 * canonical naming requested for standalone Spark Standard migrations (`canonicalName`).
 */

export interface FirestoreCollectionSpec {
  canonicalName: string;
  activePath: string;
  scope: 'root' | 'barbershop_subcollection';
  status: 'active_in_repo' | 'alias_protected_by_rules' | 'dual_root_and_subcollection';
  description: string;
}

export const ROOT_FIRESTORE_COLLECTIONS: readonly FirestoreCollectionSpec[] = [
  {
    canonicalName: 'users',
    activePath: 'users',
    scope: 'root',
    status: 'active_in_repo',
    description: 'Contas de usuários (proprietários e administradores da plataforma).',
  },
  {
    canonicalName: 'barbershops',
    activePath: 'barbershops',
    scope: 'root',
    status: 'active_in_repo',
    description: 'Documento raiz multi-tenant de cada barbearia.',
  },
  {
    canonicalName: 'platformConfig',
    activePath: 'platformSettings',
    scope: 'root',
    status: 'alias_protected_by_rules',
    description: 'Configurações globais da plataforma (alias ativo: platformSettings / systemSettings).',
  },
  {
    canonicalName: 'platformAdmins',
    activePath: 'platformAdmins',
    scope: 'root',
    status: 'active_in_repo',
    description: 'Contas individuais de superadministradores e MFA criptografado.',
  },
  {
    canonicalName: 'sessions',
    activePath: 'sessions',
    scope: 'root',
    status: 'active_in_repo',
    description: 'Sessões persistidas e revogáveis por JTI.',
  },
  {
    canonicalName: 'rateLimits',
    activePath: 'rateLimitBuckets',
    scope: 'root',
    status: 'alias_protected_by_rules',
    description: 'Buckets distribuídos de rate limiting (alias ativo: rateLimitBuckets).',
  },
  {
    canonicalName: 'webhookEvents',
    activePath: 'outboxEvents',
    scope: 'root',
    status: 'alias_protected_by_rules',
    description: 'Eventos idempotentes de webhook e outbox (aliases: uniqueConstraints / outboxEvents).',
  },
  {
    canonicalName: 'uniqueConstraints',
    activePath: 'uniqueConstraints',
    scope: 'root',
    status: 'active_in_repo',
    description: 'Travas atômicas de unicidade (slug, e-mail, mp_payment_lock, etc.).',
  },
] as const;

export const BARBERSHOP_SUBCOLLECTION_SPECS: readonly FirestoreCollectionSpec[] = [
  {
    canonicalName: 'professionals',
    activePath: 'professionals',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Profissionais e barbeiros com comissão e agenda.',
  },
  {
    canonicalName: 'teamMembers',
    activePath: 'teamMembers',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Membros da equipe e permissões RBAC granulares.',
  },
  {
    canonicalName: 'clients',
    activePath: 'clients',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Clientes CRM isolados por tenant.',
  },
  {
    canonicalName: 'services',
    activePath: 'services',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Catálogo de serviços em centavos inteiros.',
  },
  {
    canonicalName: 'products',
    activePath: 'products',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Produtos de revenda e controle de estoque inteiro.',
  },
  {
    canonicalName: 'stockMovements',
    activePath: 'stockMovements',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Entradas, saídas e estornos auditáveis de estoque.',
  },
  {
    canonicalName: 'appointments',
    activePath: 'appointments',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Agendamentos com snapshots imutáveis de preço e duração.',
  },
  {
    canonicalName: 'slotReservations',
    activePath: 'slotReservations',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Travas atômicas de conflito por profissional e data.',
  },
  {
    canonicalName: 'cashRegisters',
    activePath: 'cashRegisters',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Turnos de abertura e fechamento de caixa.',
  },
  {
    canonicalName: 'cashMovements',
    activePath: 'cashMovements',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Suprimentos, sangrias e liquidações ligadas ao caixa.',
  },
  {
    canonicalName: 'orders',
    activePath: 'orders',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Comandas e vendas PDV com itens embutidos/vinculados.',
  },
  {
    canonicalName: 'payments',
    activePath: 'payments',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Pagamentos simples ou fracionados (split payment).',
  },
  {
    canonicalName: 'expenseCategories',
    activePath: 'expenseCategories',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Categorias financeiras de despesas e receitas.',
  },
  {
    canonicalName: 'financialEntries',
    activePath: 'financialEntries',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Contas a pagar e receber em centavos inteiros.',
  },
  {
    canonicalName: 'commissionRules',
    activePath: 'commissionRules',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Regras customizadas de comissão por serviço/produto/profissional.',
  },
  {
    canonicalName: 'commissionPayouts',
    activePath: 'commissions',
    scope: 'barbershop_subcollection',
    status: 'alias_protected_by_rules',
    description: 'Repasses fechados de comissão com guarda anti-duplicidade (alias ativo: commissions).',
  },
  {
    canonicalName: 'financialGoals',
    activePath: 'goals',
    scope: 'barbershop_subcollection',
    status: 'alias_protected_by_rules',
    description: 'Metas financeiras mensais (alias ativo: goals).',
  },
  {
    canonicalName: 'financialSummaries',
    activePath: 'financialSummaries',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Resumos agregados diários/mensais para economia de leituras.',
  },
  {
    canonicalName: 'giftCards',
    activePath: 'giftCards',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Vales-presente com saldo inteiro e resgate atômico.',
  },
  {
    canonicalName: 'cutPhotos',
    activePath: 'cutPhotos',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Metadados das fotos de corte (binário sempre em StorageProvider, imageData=null).',
  },
  {
    canonicalName: 'clientNotes',
    activePath: 'clientNotes',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Observações técnicas e histórico de atendimento CRM.',
  },
  {
    canonicalName: 'subscriptionPayments',
    activePath: 'subscriptionPayments',
    scope: 'barbershop_subcollection',
    status: 'dual_root_and_subcollection',
    description: 'Cobranças de assinatura (ativo na raiz; subcoleção protegida por regras).',
  },
  {
    canonicalName: 'supportTickets',
    activePath: 'supportTickets',
    scope: 'barbershop_subcollection',
    status: 'dual_root_and_subcollection',
    description: 'Chamados de suporte (ativo na raiz; subcoleção protegida por regras).',
  },
  {
    canonicalName: 'auditLogs',
    activePath: 'auditLogs',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Trilha imutável de auditoria operacional e financeira.',
  },
  {
    canonicalName: 'integrityReports',
    activePath: 'integrityChecks',
    scope: 'barbershop_subcollection',
    status: 'alias_protected_by_rules',
    description: 'Relatórios das verificações de integridade financeira (alias ativo: integrityChecks).',
  },
  {
    canonicalName: 'settings',
    activePath: 'settings',
    scope: 'barbershop_subcollection',
    status: 'active_in_repo',
    description: 'Configurações internas por tenant (inclui activeCashRegister).',
  },
] as const;

export const ALL_CANONICAL_COLLECTION_SPECS: readonly FirestoreCollectionSpec[] = [
  ...ROOT_FIRESTORE_COLLECTIONS,
  ...BARBERSHOP_SUBCOLLECTION_SPECS,
];

export const TOTAL_CANONICAL_ROOT_COLLECTIONS = ROOT_FIRESTORE_COLLECTIONS.length;
export const TOTAL_CANONICAL_SUBCOLLECTIONS = BARBERSHOP_SUBCOLLECTION_SPECS.length;
