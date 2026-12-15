-- Reverte 002. Apaga o texto de apresentação, o banner e a marcação de quem criou cada agendamento.
REVOKE UPDATE (about, banner, banner_mime, banner_version) ON tenants FROM agenda_app;
ALTER TABLE appointments DROP COLUMN IF EXISTS booked_by;
ALTER TABLE tenants DROP COLUMN IF EXISTS banner_version, DROP COLUMN IF EXISTS banner_mime,
  DROP COLUMN IF EXISTS banner, DROP COLUMN IF EXISTS about;
