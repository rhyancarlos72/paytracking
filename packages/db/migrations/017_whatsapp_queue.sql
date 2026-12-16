-- Fila diária de WhatsApp no admin (envio manual pelo wa.me): em que etapa cada pessoa está
ALTER TABLE users ADD COLUMN IF NOT EXISTS wa_stage smallint NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS wa_sent_at timestamptz;
