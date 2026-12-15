-- Recuperação de clientes que pararam de entrar (e-mail automático + WhatsApp pelo admin).
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text;                         -- WhatsApp, só dígitos com DDI (ex.: 5511999998888)
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at timestamptz;         -- último uso do painel (as sessões antigas são apagadas)
ALTER TABLE users ADD COLUMN IF NOT EXISTS reengage_stage smallint NOT NULL DEFAULT 0; -- 0 = nada enviado neste período de ausência
ALTER TABLE users ADD COLUMN IF NOT EXISTS reengage_sent_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS marketing_opt_out_at timestamptz;   -- pediu para não receber lembretes

-- ponto de partida: o uso mais recente conhecido (sessão, login registrado ou a criação da conta)
UPDATE users u SET last_active_at = GREATEST(
    u.created_at,
    (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id),
    (SELECT max(a.created_at) FROM audit_log a WHERE a.user_id = u.id AND a.action = 'auth.login'))
 WHERE u.last_active_at IS NULL;

CREATE INDEX IF NOT EXISTS users_reengage_idx ON users(last_active_at) WHERE marketing_opt_out_at IS NULL AND blocked_at IS NULL;
