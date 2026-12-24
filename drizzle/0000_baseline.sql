-- iBarbear Studio 3.2.1 -> Baseline Idempotente (PostgreSQL)
-- Preserva integralmente tabelas e registros existentes.

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT,
  email_verified BOOLEAN NOT NULL DEFAULT false,
  verification_token TEXT,
  reset_token TEXT,
  reset_token_expires_at TIMESTAMP,
  role TEXT NOT NULL DEFAULT 'owner',
  avatar_url TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS barbershops (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  logo_url TEXT,
  cover_url TEXT,
  gallery_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  accent_color TEXT NOT NULL DEFAULT '#6842FF',
  theme_style TEXT NOT NULL DEFAULT 'minimal',
  phone TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  instagram TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  business_hours_json JSONB NOT NULL,
  crm_config_json JSONB,
  finance_config_json JSONB,
  show_products BOOLEAN NOT NULL DEFAULT true,
  onboarding_step INTEGER NOT NULL DEFAULT 1,
  onboarding_completed BOOLEAN NOT NULL DEFAULT false,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  is_sandbox BOOLEAN NOT NULL DEFAULT false,
  sandbox_parent_shop_id INTEGER,
  sandbox_last_reset_at TIMESTAMP,
  is_published BOOLEAN NOT NULL DEFAULT false,
  plan TEXT NOT NULL DEFAULT 'trial',
  subscription_status TEXT NOT NULL DEFAULT 'trialing',
  subscription_expires_at TIMESTAMP NOT NULL,
  mp_preapproval_id TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS barbershops_owner_idx ON barbershops(owner_id);

CREATE TABLE IF NOT EXISTS professionals (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  display_name TEXT,
  specialty TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  commission_rate INTEGER NOT NULL DEFAULT 50,
  card_fee_rate INTEGER NOT NULL DEFAULT 0,
  deduct_card_fee BOOLEAN NOT NULL DEFAULT false,
  work_hours_json JSONB NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS professionals_shop_idx ON professionals(barbershop_id);

CREATE TABLE IF NOT EXISTS team_members (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  professional_id INTEGER REFERENCES professionals(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'reception',
  permissions_json JSONB,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS team_members_shop_idx ON team_members(barbershop_id);

CREATE TABLE IF NOT EXISTS clients (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  whatsapp TEXT NOT NULL,
  normalized_phone TEXT NOT NULL,
  email TEXT,
  birth_date TEXT,
  photo_url TEXT,
  notes TEXT NOT NULL DEFAULT '',
  preferences TEXT NOT NULL DEFAULT '',
  preferred_professional_id INTEGER REFERENCES professionals(id) ON DELETE SET NULL,
  appointment_reminders_consent BOOLEAN NOT NULL DEFAULT true,
  promo_consent BOOLEAN NOT NULL DEFAULT false,
  promo_consent_at TIMESTAMP,
  promo_consent_source TEXT,
  promo_consent_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  photo_consent BOOLEAN NOT NULL DEFAULT false,
  photo_consent_at TIMESTAMP,
  photo_consent_source TEXT,
  photo_consent_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  credit_balance_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  shared_phone_flag BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS clients_shop_idx ON clients(barbershop_id);
CREATE INDEX IF NOT EXISTS clients_shop_phone_idx ON clients(barbershop_id, normalized_phone);

CREATE TABLE IF NOT EXISTS services (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'Cabelo',
  price_cents INTEGER NOT NULL,
  duration_minutes INTEGER NOT NULL,
  default_commission_rate INTEGER,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS services_shop_idx ON services(barbershop_id);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Finalização',
  description TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  barcode TEXT,
  cost_cents INTEGER NOT NULL DEFAULT 0,
  price_cents INTEGER NOT NULL,
  stock_quantity INTEGER NOT NULL DEFAULT 0,
  min_stock INTEGER NOT NULL DEFAULT 3,
  is_active BOOLEAN NOT NULL DEFAULT true,
  show_on_public BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS products_shop_idx ON products(barbershop_id);

CREATE TABLE IF NOT EXISTS stock_movements (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS stock_movements_product_idx ON stock_movements(product_id);

CREATE TABLE IF NOT EXISTS appointments (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  professional_id INTEGER NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  service_name_snapshot TEXT NOT NULL,
  price_cents_snapshot INTEGER NOT NULL,
  duration_minutes_snapshot INTEGER NOT NULL,
  commission_rate_snapshot INTEGER NOT NULL DEFAULT 50,
  card_fee_rate_snapshot INTEGER NOT NULL DEFAULT 0,
  deduct_card_fee_snapshot BOOLEAN NOT NULL DEFAULT false,
  payment_method TEXT NOT NULL DEFAULT 'pix',
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  client_name TEXT NOT NULL,
  client_whatsapp TEXT NOT NULL,
  client_email TEXT,
  notes TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  start_minutes INTEGER NOT NULL,
  end_minutes INTEGER NOT NULL,
  original_date TEXT,
  original_start_minutes INTEGER,
  effective_date TEXT,
  effective_start_minutes INTEGER,
  effective_completed_at TIMESTAMP,
  anticipated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  anticipation_reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  source TEXT NOT NULL DEFAULT 'public',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS appointments_shop_date_idx ON appointments(barbershop_id, date);
CREATE INDEX IF NOT EXISTS appointments_prof_date_idx ON appointments(professional_id, date);
CREATE INDEX IF NOT EXISTS appointments_client_idx ON appointments(client_id);

CREATE TABLE IF NOT EXISTS cash_registers (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  opened_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  opened_by_name TEXT NOT NULL DEFAULT 'Operador',
  opened_at TIMESTAMP NOT NULL DEFAULT NOW(),
  opening_balance_cents INTEGER NOT NULL DEFAULT 0,
  opening_notes TEXT NOT NULL DEFAULT '',
  closed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  closed_by_name TEXT,
  closed_at TIMESTAMP,
  expected_cash_cents INTEGER NOT NULL DEFAULT 0,
  counted_cash_cents INTEGER,
  divergence_cents INTEGER,
  divergence_reason TEXT,
  blind_mode BOOLEAN NOT NULL DEFAULT false,
  denominations_json JSONB,
  alerts_snapshot_json JSONB,
  approved_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_by_name TEXT,
  summary_json JSONB
);
CREATE INDEX IF NOT EXISTS cash_registers_shop_idx ON cash_registers(barbershop_id, opened_at);
CREATE UNIQUE INDEX IF NOT EXISTS cash_registers_one_open_per_shop_idx ON cash_registers(barbershop_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS cash_movements (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  cash_register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
  type TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash',
  amount_cents INTEGER NOT NULL,
  net_amount_cents INTEGER NOT NULL,
  fee_cents INTEGER NOT NULL DEFAULT 0,
  settled BOOLEAN NOT NULL DEFAULT true,
  reason TEXT NOT NULL DEFAULT '',
  origin_or_dest TEXT NOT NULL DEFAULT '',
  reference_type TEXT,
  reference_id TEXT,
  idempotency_key TEXT UNIQUE,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL DEFAULT 'Operador',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cash_movements_register_idx ON cash_movements(cash_register_id);
CREATE INDEX IF NOT EXISTS cash_movements_shop_idx ON cash_movements(barbershop_id, created_at);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL DEFAULT 'tab',
  status TEXT NOT NULL DEFAULT 'open',
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  client_name TEXT NOT NULL DEFAULT 'Cliente avulso',
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  professional_id INTEGER REFERENCES professionals(id) ON DELETE SET NULL,
  subtotal_cents INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  discount_reason TEXT NOT NULL DEFAULT '',
  discount_approved_by_user_id INTEGER,
  discount_approved_by_name TEXT,
  discount_approval_json JSONB,
  surcharge_cents INTEGER NOT NULL DEFAULT 0,
  tip_cents INTEGER NOT NULL DEFAULT 0,
  tax_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL DEFAULT 0,
  paid_cents INTEGER NOT NULL DEFAULT 0,
  refunded_cents INTEGER NOT NULL DEFAULT 0,
  balance_cents INTEGER NOT NULL DEFAULT 0,
  correlation_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  cancel_reason TEXT,
  opened_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  closed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  effective_date TEXT NOT NULL,
  paid_at TIMESTAMP,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS orders_shop_status_idx ON orders(barbershop_id, status);
CREATE INDEX IF NOT EXISTS orders_shop_date_idx ON orders(barbershop_id, effective_date);
CREATE INDEX IF NOT EXISTS orders_appointment_idx ON orders(appointment_id);
CREATE INDEX IF NOT EXISTS orders_client_idx ON orders(client_id);

CREATE TABLE IF NOT EXISTS order_items (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_type TEXT NOT NULL,
  service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  professional_id INTEGER REFERENCES professionals(id) ON DELETE SET NULL,
  description_snapshot TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price_cents INTEGER NOT NULL,
  cost_cents_snapshot INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL,
  commission_rate_snapshot INTEGER NOT NULL DEFAULT 0,
  commission_fixed_cents INTEGER NOT NULL DEFAULT 0,
  commission_cents INTEGER NOT NULL DEFAULT 0,
  commission_rule_source TEXT NOT NULL DEFAULT 'default',
  returned_quantity INTEGER NOT NULL DEFAULT 0,
  restocked_quantity INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items(order_id);
CREATE INDEX IF NOT EXISTS order_items_shop_prof_idx ON order_items(barbershop_id, professional_id);

CREATE TABLE IF NOT EXISTS order_payments (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  cash_register_id INTEGER REFERENCES cash_registers(id) ON DELETE SET NULL,
  method TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  applied_payment_cents INTEGER NOT NULL DEFAULT 0,
  tendered_cents INTEGER NOT NULL DEFAULT 0,
  change_cents INTEGER NOT NULL DEFAULT 0,
  refunded_cents INTEGER NOT NULL DEFAULT 0,
  correlation_id TEXT,
  card_brand TEXT,
  card_acquirer TEXT,
  installments INTEGER NOT NULL DEFAULT 1,
  fee_rate_bps INTEGER NOT NULL DEFAULT 0,
  anticipation_fee_bps INTEGER NOT NULL DEFAULT 0,
  fee_cents INTEGER NOT NULL DEFAULT 0,
  net_amount_cents INTEGER NOT NULL,
  settlement_days INTEGER NOT NULL DEFAULT 0,
  expected_settlement_date TEXT NOT NULL,
  settlement_status TEXT NOT NULL DEFAULT 'settled',
  origin TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'active',
  refund_reason TEXT,
  idempotency_key TEXT UNIQUE,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  paid_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS order_payments_order_idx ON order_payments(order_id);
CREATE INDEX IF NOT EXISTS order_payments_shop_idx ON order_payments(barbershop_id, paid_at);

CREATE TABLE IF NOT EXISTS expense_categories (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'operational',
  is_default BOOLEAN NOT NULL DEFAULT false,
  color TEXT NOT NULL DEFAULT '#6842FF',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS expense_categories_shop_idx ON expense_categories(barbershop_id);

CREATE TABLE IF NOT EXISTS financial_entries (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  category_id INTEGER REFERENCES expense_categories(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  counterparty TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL,
  paid_amount_cents INTEGER NOT NULL DEFAULT 0,
  interest_cents INTEGER NOT NULL DEFAULT 0,
  fine_cents INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  competence_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  paid_date TEXT,
  payment_method TEXT,
  recurrence TEXT NOT NULL DEFAULT 'once',
  recurrence_group_id TEXT,
  recurrence_seq INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  cash_register_id INTEGER REFERENCES cash_registers(id) ON DELETE SET NULL,
  receipt_url TEXT,
  notes TEXT NOT NULL DEFAULT '',
  is_system_generated BOOLEAN NOT NULL DEFAULT false,
  idempotency_key TEXT UNIQUE,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS financial_entries_shop_kind_idx ON financial_entries(barbershop_id, kind, due_date);
CREATE INDEX IF NOT EXISTS financial_entries_shop_comp_idx ON financial_entries(barbershop_id, competence_date);
CREATE UNIQUE INDEX IF NOT EXISTS financial_entries_recurrence_seq_idx ON financial_entries(barbershop_id, recurrence_group_id, recurrence_seq) WHERE recurrence_group_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS commission_rules (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  professional_id INTEGER REFERENCES professionals(id) ON DELETE CASCADE,
  item_type TEXT NOT NULL DEFAULT 'service',
  service_id INTEGER REFERENCES services(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
  rule_type TEXT NOT NULL DEFAULT 'percent',
  percent_rate INTEGER NOT NULL DEFAULT 50,
  fixed_cents INTEGER NOT NULL DEFAULT 0,
  progressive_tiers_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  day_keys_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  start_hour TEXT,
  end_hour TEXT,
  priority INTEGER NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS commission_rules_shop_idx ON commission_rules(barbershop_id);

CREATE TABLE IF NOT EXISTS commission_payouts (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  professional_id INTEGER NOT NULL REFERENCES professionals(id) ON DELETE RESTRICT,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  gross_cents INTEGER NOT NULL DEFAULT 0,
  card_fee_cents INTEGER NOT NULL DEFAULT 0,
  advance_cents INTEGER NOT NULL DEFAULT 0,
  commission_cents INTEGER NOT NULL DEFAULT 0,
  net_payout_cents INTEGER NOT NULL DEFAULT 0,
  services_count INTEGER NOT NULL DEFAULT 0,
  products_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'paid',
  financial_entry_id INTEGER REFERENCES financial_entries(id) ON DELETE SET NULL,
  cash_register_id INTEGER REFERENCES cash_registers(id) ON DELETE SET NULL,
  payment_method TEXT,
  notes TEXT NOT NULL DEFAULT '',
  item_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  paid_at TIMESTAMP,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS commission_payouts_shop_prof_idx ON commission_payouts(barbershop_id, professional_id);

CREATE TABLE IF NOT EXISTS financial_goals (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'shop',
  professional_id INTEGER REFERENCES professionals(id) ON DELETE CASCADE,
  metric TEXT NOT NULL DEFAULT 'revenue',
  period_type TEXT NOT NULL DEFAULT 'monthly',
  period_key TEXT NOT NULL,
  target_value INTEGER NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS financial_goals_shop_idx ON financial_goals(barbershop_id, period_key);

CREATE TABLE IF NOT EXISTS gift_cards (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  initial_cents INTEGER NOT NULL,
  balance_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS gift_cards_shop_idx ON gift_cards(barbershop_id);

CREATE TABLE IF NOT EXISTS client_cut_photos (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  professional_id INTEGER REFERENCES professionals(id) ON DELETE SET NULL,
  image_url TEXT,
  image_data TEXT,
  image_mime_type TEXT,
  caption TEXT NOT NULL DEFAULT '',
  consent_granted BOOLEAN NOT NULL DEFAULT false,
  is_private BOOLEAN NOT NULL DEFAULT true,
  taken_at TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS client_cut_photos_client_idx ON client_cut_photos(barbershop_id, client_id);

CREATE TABLE IF NOT EXISTS client_activity_notes (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL DEFAULT 'Equipe',
  content TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS client_notes_client_idx ON client_activity_notes(barbershop_id, client_id);

CREATE TABLE IF NOT EXISTS subscription_payments (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  payment_method TEXT NOT NULL DEFAULT 'mercadopago',
  idempotency_key TEXT NOT NULL UNIQUE,
  mp_payment_id TEXT UNIQUE,
  mp_preference_id TEXT,
  checkout_url TEXT,
  paid_at TIMESTAMP,
  period_start TIMESTAMP,
  period_end TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sub_payments_shop_idx ON subscription_payments(barbershop_id);

CREATE TABLE IF NOT EXISTS support_tickets (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER REFERENCES barbershops(id) ON DELETE SET NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT 'Sistema',
  actor_role TEXT NOT NULL DEFAULT 'system',
  module TEXT NOT NULL DEFAULT 'geral',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  reason TEXT,
  before_json JSONB,
  after_json JSONB,
  details_json JSONB,
  ip_address TEXT,
  user_agent TEXT,
  is_sandbox BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_logs_shop_idx ON audit_logs(barbershop_id);
CREATE INDEX IF NOT EXISTS audit_logs_shop_created_idx ON audit_logs(barbershop_id, created_at);
CREATE INDEX IF NOT EXISTS audit_logs_shop_entity_idx ON audit_logs(barbershop_id, entity_type);

CREATE TABLE IF NOT EXISTS integrity_reports (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
  run_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  run_by_name TEXT NOT NULL DEFAULT 'Sistema',
  overall_status TEXT NOT NULL DEFAULT 'ok',
  ok_count INTEGER NOT NULL DEFAULT 0,
  warning_count INTEGER NOT NULL DEFAULT 0,
  critical_count INTEGER NOT NULL DEFAULT 0,
  checks_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS integrity_reports_shop_idx ON integrity_reports(barbershop_id, created_at);

CREATE TABLE IF NOT EXISTS client_error_logs (
  id SERIAL PRIMARY KEY,
  barbershop_id INTEGER REFERENCES barbershops(id) ON DELETE SET NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  route TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  stack TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_config (
  id SERIAL PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  value TEXT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);
