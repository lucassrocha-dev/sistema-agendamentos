// Tabelas para o Drizzle ORM (consultas tipadas e sempre parametrizadas).
// A fonte da verdade do schema são as migrations SQL; este arquivo as espelha.
import { pgTable, uuid, text, integer, boolean, timestamp, jsonb, smallint, bigint, bigserial, customType } from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export interface Theme {
  primary?: string; accent?: string; background?: string; surface?: string; text?: string;
  font?: 'jakarta' | 'serif' | 'rounded' | 'system' | 'delicate'; radius?: 'soft' | 'round' | 'square'; mode?: 'light' | 'dark';
}

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  tagline: text('tagline').notNull(),
  address: text('address').notNull(),
  contactPhone: text('contact_phone').notNull(),
  timezone: text('timezone').notNull(),
  theme: jsonb('theme').$type<Theme>().notNull(),
  logo: bytea('logo'),
  logoMime: text('logo_mime'),
  logoVersion: integer('logo_version').notNull(),
  about: text('about').notNull(),
  banner: bytea('banner'),
  bannerMime: text('banner_mime'),
  bannerVersion: integer('banner_version').notNull(),
  slotStepMin: integer('slot_step_min').notNull(),
  minNoticeMin: integer('min_notice_min').notNull(),
  maxDaysAhead: integer('max_days_ahead').notNull(),
  cancelNoticeMin: integer('cancel_notice_min').notNull(),
  maxActiveBookings: integer('max_active_bookings').notNull(),
  allowedCountries: text('allowed_countries').array().notNull(),
  otpDailyBudget: integer('otp_daily_budget').notNull(),
  status: text('status').notNull(),
  createdAt: ts('created_at').notNull(),
});

export const services = pgTable('services', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  durationMin: integer('duration_min').notNull(),
  priceCents: integer('price_cents').notNull(),
  active: boolean('active').notNull().default(true),
  sort: integer('sort').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const professionals = pgTable('professionals', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  bio: text('bio').notNull().default(''),
  active: boolean('active').notNull().default(true),
  sort: integer('sort').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const professionalServices = pgTable('professional_services', {
  tenantId: uuid('tenant_id').notNull(),
  professionalId: uuid('professional_id').notNull(),
  serviceId: uuid('service_id').notNull(),
});

export const workingHours = pgTable('working_hours', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  professionalId: uuid('professional_id').notNull(),
  weekday: smallint('weekday').notNull(),
  startMin: integer('start_min').notNull(),
  endMin: integer('end_min').notNull(),
});

export const timeOff = pgTable('time_off', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  professionalId: uuid('professional_id'),
  startsAt: ts('starts_at').notNull(),
  endsAt: ts('ends_at').notNull(),
  reason: text('reason').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const customers = pgTable('customers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  phoneHash: text('phone_hash').notNull(),
  phoneEnc: text('phone_enc'),
  name: text('name'),
  consentAt: ts('consent_at'),
  consentVersion: text('consent_version'),
  status: text('status').notNull().default('active'),
  sessionEpoch: integer('session_epoch').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastLoginAt: ts('last_login_at'),
  deletedAt: ts('deleted_at'),
});

export const staff = pgTable('staff', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  phoneHash: text('phone_hash').notNull(),
  phoneEnc: text('phone_enc').notNull(),
  name: text('name').notNull(),
  role: text('role').$type<'owner' | 'staff'>().notNull(),
  status: text('status').$type<'invited' | 'active' | 'disabled'>().notNull().default('invited'),
  inviteExpiresAt: ts('invite_expires_at'),
  totpSecretEnc: text('totp_secret_enc'),
  totpPendingEnc: text('totp_pending_enc'),
  totpLastStep: bigint('totp_last_step', { mode: 'number' }).notNull().default(0),
  sessionEpoch: integer('session_epoch').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastLoginAt: ts('last_login_at'),
});

export const staffRecoveryCodes = pgTable('staff_recovery_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  codeHash: text('code_hash').notNull(),
  usedAt: ts('used_at'),
});

export const otpChallenges = pgTable('otp_challenges', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  phoneHash: text('phone_hash').notNull(),
  purpose: text('purpose').$type<'customer' | 'staff'>().notNull(),
  codeHash: text('code_hash').notNull(),
  sent: boolean('sent').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: ts('expires_at').notNull(),
  consumedAt: ts('consumed_at'),
  ipHash: text('ip_hash').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  kind: text('kind').$type<'customer' | 'staff'>().notNull(),
  subjectId: uuid('subject_id').notNull(),
  mfaOk: boolean('mfa_ok').notNull().default(false),
  epoch: integer('epoch').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastSeen: ts('last_seen').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
});

export const appointments = pgTable('appointments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  customerId: uuid('customer_id').notNull(),
  professionalId: uuid('professional_id').notNull(),
  serviceId: uuid('service_id').notNull(),
  startsAt: ts('starts_at').notNull(),
  endsAt: ts('ends_at').notNull(),
  status: text('status').$type<'booked' | 'cancelled' | 'completed' | 'no_show'>().notNull().default('booked'),
  serviceName: text('service_name').notNull(),
  professionalName: text('professional_name').notNull(),
  priceCents: integer('price_cents').notNull(),
  cancelledBy: text('cancelled_by').$type<'customer' | 'staff'>(),
  bookedBy: text('booked_by').$type<'customer' | 'staff'>().notNull().default('customer'),
  cancelledAt: ts('cancelled_at'),
  rescheduledTo: uuid('rescheduled_to'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const auditLog = pgTable('audit_log', {
  seq: bigserial('seq', { mode: 'number' }).primaryKey(),
  tenantId: uuid('tenant_id'),
  ts: ts('ts').notNull(),
  actor: text('actor'),
  action: text('action').notNull(),
  target: text('target'),
  outcome: text('outcome').notNull(),
  ipHash: text('ip_hash'),
  requestId: text('request_id'),
  details: text('details'),
  prevHash: text('prev_hash').notNull(),
  hash: text('hash').notNull(),
});

export const powUsed = pgTable('pow_used', {
  id: text('id').primaryKey(),
  expiresAt: ts('expires_at').notNull(),
});

export const rateEvents = pgTable('rate_events', {
  kind: text('kind').notNull(),
  keyHash: text('key_hash').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
