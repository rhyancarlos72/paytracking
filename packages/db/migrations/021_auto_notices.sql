-- Avisos automáticos no celular: resultado do dia (12h e 22h) e saldo da conta de anúncios acabando. Aditiva.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS notify_midday boolean NOT NULL DEFAULT true;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS notify_night boolean NOT NULL DEFAULT true;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS notify_low_balance boolean NOT NULL DEFAULT true;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS notify_low_balance_at integer NOT NULL DEFAULT 50; -- na moeda da conta de anúncios
-- controle de repetição: último dia (fuso da conta) em que cada resumo saiu, e a última situação do saldo ("act_1:low")
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS report_midday_on date;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS report_night_on date;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS low_balance_state text;
