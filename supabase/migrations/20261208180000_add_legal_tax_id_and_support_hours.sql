ALTER TABLE public.business_settings
  ADD COLUMN IF NOT EXISTS legal_tax_id text,
  ADD COLUMN IF NOT EXISTS customer_service_hours text;