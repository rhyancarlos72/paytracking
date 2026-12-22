-- GG Checkout como origem de vendas (webhook de origem Checkout)
ALTER TABLE integrations DROP CONSTRAINT IF EXISTS integrations_provider_check;
ALTER TABLE integrations ADD CONSTRAINT integrations_provider_check
  CHECK (provider IN ('checkout', 'kiwify', 'cakto', 'kirvano', 'hotmart', 'lowify', 'wiapay', 'ggcheckout'));
