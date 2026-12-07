-- Texto personalizado das notificações de venda (por organização). NULL = padrão.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS notify_title text;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS notify_label text;
