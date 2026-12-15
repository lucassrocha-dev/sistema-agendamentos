-- Reverte 001. DESTRUTIVO: apaga todos os dados. Só rode com backup verificado (npm run backup).
DROP TABLE IF EXISTS rate_events, pow_used, audit_log, appointments, sessions, otp_challenges,
  staff_recovery_codes, staff, customers, time_off, working_hours, professional_services,
  professionals, services, tenants CASCADE;
DROP FUNCTION IF EXISTS app_tenant();
