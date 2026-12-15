-- 002: página de apresentação (texto "sobre"), banner da empresa e marcação de quem criou o agendamento.
ALTER TABLE tenants
  ADD COLUMN about          text NOT NULL DEFAULT '' CHECK (char_length(about) <= 1200),
  ADD COLUMN banner         bytea CHECK (banner IS NULL OR octet_length(banner) <= 1572864),
  ADD COLUMN banner_mime    text CHECK (banner_mime IN ('image/png', 'image/jpeg', 'image/webp')),
  ADD COLUMN banner_version integer NOT NULL DEFAULT 0;

-- Quem marcou: o próprio cliente (app) ou a equipe pelo painel (atendimento de balcão/telefone).
ALTER TABLE appointments
  ADD COLUMN booked_by text NOT NULL DEFAULT 'customer' CHECK (booked_by IN ('customer', 'staff'));

GRANT UPDATE (about, banner, banner_mime, banner_version) ON tenants TO agenda_app;
