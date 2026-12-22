-- De onde veio cada cadastro (YouTube, Instagram, Google, Meta Ads, direto...): primeiro acesso ao site,
-- gravado num cookie do próprio domínio (vale também para o cadastro com Google).
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS source   text;  -- rótulo já classificado (ex.: 'YouTube')
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS referrer text;  -- só o domínio de quem mandou (ex.: 'youtube.com')
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS landing  text;  -- página de entrada (sem parâmetros sensíveis)
