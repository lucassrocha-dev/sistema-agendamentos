-- 001: schema inicial do sistema de agendamentos.
-- Regras de integridade ficam NO BANCO (não só no código):
--   * conflito de horário: constraint de exclusão (profissional + intervalo) para agendamentos ativos;
--   * isolamento entre empresas: FKs compostas (tenant_id, id) + Row Level Security;
--   * privilégio mínimo: o usuário da aplicação recebe só o que precisa, tabela a tabela.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Empresa atual da transação (SET LOCAL app.tenant_id). Sem valor → NULL → nenhuma linha (falha fechada).
CREATE FUNCTION app_tenant() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE TABLE tenants (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  name                text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  tagline             text NOT NULL DEFAULT '' CHECK (char_length(tagline) <= 140),
  address             text NOT NULL DEFAULT '' CHECK (char_length(address) <= 200),
  contact_phone       text NOT NULL DEFAULT '' CHECK (char_length(contact_phone) <= 20),
  timezone            text NOT NULL DEFAULT 'America/Sao_Paulo' CHECK (char_length(timezone) <= 64),
  theme               jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(theme) = 'object' AND pg_column_size(theme) < 4096),
  logo                bytea CHECK (logo IS NULL OR octet_length(logo) <= 262144),
  logo_mime           text CHECK (logo_mime IN ('image/png', 'image/jpeg', 'image/webp')),
  logo_version        integer NOT NULL DEFAULT 0,
  slot_step_min       integer NOT NULL DEFAULT 15 CHECK (slot_step_min IN (5, 10, 15, 20, 30, 60)),
  min_notice_min      integer NOT NULL DEFAULT 60 CHECK (min_notice_min BETWEEN 0 AND 10080),
  max_days_ahead      integer NOT NULL DEFAULT 30 CHECK (max_days_ahead BETWEEN 1 AND 365),
  cancel_notice_min   integer NOT NULL DEFAULT 120 CHECK (cancel_notice_min BETWEEN 0 AND 10080),
  max_active_bookings integer NOT NULL DEFAULT 3 CHECK (max_active_bookings BETWEEN 1 AND 20),
  -- Controlados só pela plataforma (custo de envio): o usuário da aplicação não pode alterá-los.
  allowed_countries   text[] NOT NULL DEFAULT ARRAY['55'],
  otp_daily_budget    integer NOT NULL DEFAULT 300 CHECK (otp_daily_budget BETWEEN 0 AND 100000),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE services (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  description  text NOT NULL DEFAULT '' CHECK (char_length(description) <= 300),
  duration_min integer NOT NULL CHECK (duration_min BETWEEN 5 AND 600),
  price_cents  integer NOT NULL CHECK (price_cents BETWEEN 0 AND 100000000),
  active       boolean NOT NULL DEFAULT true,
  sort         integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE professionals (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  bio        text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 200),
  active     boolean NOT NULL DEFAULT true,
  sort       integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE professional_services (
  tenant_id       uuid NOT NULL,
  professional_id uuid NOT NULL,
  service_id      uuid NOT NULL,
  PRIMARY KEY (professional_id, service_id),
  FOREIGN KEY (tenant_id, professional_id) REFERENCES professionals(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, service_id) REFERENCES services(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE working_hours (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  professional_id uuid NOT NULL,
  weekday         smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min       integer NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min         integer NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
  CHECK (end_min > start_min),
  FOREIGN KEY (tenant_id, professional_id) REFERENCES professionals(tenant_id, id) ON DELETE CASCADE,
  -- Dois turnos do mesmo profissional no mesmo dia não podem se sobrepor.
  EXCLUDE USING gist (professional_id WITH =, weekday WITH =, int4range(start_min, end_min) WITH &&)
);

CREATE TABLE time_off (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  professional_id uuid, -- NULL = a empresa inteira fecha (feriado, por exemplo)
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  reason          text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 120),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '366 days'),
  FOREIGN KEY (tenant_id, professional_id) REFERENCES professionals(tenant_id, id) ON DELETE CASCADE
);

-- Telefone: phone_hash = HMAC-SHA256(LOOKUP_KEY, e164) para busca; phone_enc = AES-256-GCM para exibição.
CREATE TABLE customers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  phone_hash      text NOT NULL CHECK (char_length(phone_hash) = 64),
  phone_enc       text,
  name            text CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 80),
  consent_at      timestamptz,
  consent_version text CHECK (consent_version IS NULL OR char_length(consent_version) <= 20),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  session_epoch   integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_login_at   timestamptz,
  deleted_at      timestamptz,
  UNIQUE (tenant_id, phone_hash),
  UNIQUE (tenant_id, id)
);

CREATE TABLE staff (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  phone_hash        text NOT NULL CHECK (char_length(phone_hash) = 64),
  phone_enc         text NOT NULL,
  name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  role              text NOT NULL CHECK (role IN ('owner', 'staff')),
  status            text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  invite_expires_at timestamptz,
  totp_secret_enc   text,
  totp_pending_enc  text,
  totp_last_step    bigint NOT NULL DEFAULT 0,
  session_epoch     integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_login_at     timestamptz,
  CHECK (status <> 'active' OR totp_secret_enc IS NOT NULL),
  UNIQUE (tenant_id, phone_hash),
  UNIQUE (tenant_id, id)
);

CREATE TABLE staff_recovery_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  staff_id   uuid NOT NULL,
  code_hash  text NOT NULL CHECK (char_length(code_hash) = 64),
  used_at    timestamptz,
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX ON staff_recovery_codes (staff_id);

-- Códigos de acesso: só o HMAC(OTP_PEPPER, id|código) é guardado; 5 tentativas; uso único.
CREATE TABLE otp_challenges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  phone_hash  text NOT NULL CHECK (char_length(phone_hash) = 64),
  purpose     text NOT NULL CHECK (purpose IN ('customer', 'staff')),
  code_hash   text NOT NULL CHECK (char_length(code_hash) = 64),
  sent        boolean NOT NULL,
  attempts    integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz,
  ip_hash     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON otp_challenges (tenant_id, phone_hash, created_at DESC);
CREATE INDEX ON otp_challenges (tenant_id, created_at);

CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  kind        text NOT NULL CHECK (kind IN ('customer', 'staff')),
  subject_id  uuid NOT NULL,
  mfa_ok      boolean NOT NULL DEFAULT false,
  epoch       integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);
CREATE INDEX ON sessions (tenant_id, kind, subject_id);

CREATE TABLE appointments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  customer_id       uuid NOT NULL,
  professional_id   uuid NOT NULL,
  service_id        uuid NOT NULL,
  starts_at         timestamptz NOT NULL,
  ends_at           timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'cancelled', 'completed', 'no_show')),
  service_name      text NOT NULL,
  professional_name text NOT NULL,
  price_cents       integer NOT NULL CHECK (price_cents >= 0),
  cancelled_by      text CHECK (cancelled_by IN ('customer', 'staff')),
  cancelled_at      timestamptz,
  rescheduled_to    uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '10 hours'),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id),
  FOREIGN KEY (tenant_id, professional_id) REFERENCES professionals(tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES services(tenant_id, id),
  -- A REGRA PRINCIPAL: o mesmo profissional nunca tem dois agendamentos ativos que se sobreponham.
  CONSTRAINT appointments_no_overlap EXCLUDE USING gist (
    professional_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (status = 'booked')
);
CREATE INDEX ON appointments (tenant_id, starts_at);
CREATE INDEX ON appointments (tenant_id, customer_id, starts_at);

-- Trilha de auditoria encadeada por HMAC, uma cadeia por empresa (tenant_id NULL = plataforma).
CREATE TABLE audit_log (
  seq        bigserial PRIMARY KEY,
  tenant_id  uuid,
  ts         timestamptz NOT NULL,
  actor      text,
  action     text NOT NULL,
  target     text,
  outcome    text NOT NULL,
  ip_hash    text,
  request_id text,
  details    text,
  prev_hash  text NOT NULL,
  hash       text NOT NULL
);
CREATE INDEX ON audit_log (tenant_id, seq);

-- Anti-robô (prova de trabalho): desafios já usados não podem ser reaproveitados.
CREATE TABLE pow_used (
  id         text PRIMARY KEY CHECK (char_length(id) <= 64),
  expires_at timestamptz NOT NULL
);

-- Contadores globais de abuso (chaves só como HMAC; sem dado pessoal em claro).
CREATE TABLE rate_events (
  kind       text NOT NULL,
  key_hash   text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON rate_events (kind, key_hash, created_at);

-- ---------------- Row Level Security ----------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['services', 'professionals', 'professional_services', 'working_hours', 'time_off',
                           'customers', 'staff', 'staff_recovery_codes', 'otp_challenges', 'sessions', 'appointments']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenants_read ON tenants FOR SELECT USING (true);
CREATE POLICY tenants_update ON tenants FOR UPDATE USING (id = app_tenant()) WITH CHECK (id = app_tenant());

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_tenant ON audit_log USING (tenant_id IS NOT DISTINCT FROM app_tenant())
  WITH CHECK (tenant_id IS NOT DISTINCT FROM app_tenant());

-- ---------------- Privilégios do usuário da aplicação ----------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT SELECT ON tenants TO agenda_app;
GRANT UPDATE (name, tagline, address, contact_phone, timezone, theme, logo, logo_mime, logo_version,
              slot_step_min, min_notice_min, max_days_ahead, cancel_notice_min, max_active_bookings)
  ON tenants TO agenda_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON services, professionals, professional_services, working_hours, time_off,
  staff_recovery_codes, sessions TO agenda_app;
GRANT SELECT, INSERT, UPDATE ON customers, staff, otp_challenges, appointments TO agenda_app;
GRANT DELETE ON otp_challenges TO agenda_app;
GRANT SELECT, INSERT ON audit_log TO agenda_app;
GRANT USAGE ON SEQUENCE audit_log_seq_seq TO agenda_app;
GRANT SELECT, INSERT, DELETE ON pow_used, rate_events TO agenda_app;
GRANT EXECUTE ON FUNCTION app_tenant() TO agenda_app;
