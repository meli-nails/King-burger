ALTER TABLE public.business_settings
  ADD COLUMN IF NOT EXISTS legal_responsible_name text,
  ADD COLUMN IF NOT EXISTS legal_address text,
  ADD COLUMN IF NOT EXISTS privacy_contact_email text;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS legal_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS privacy_policy_version text,
  ADD COLUMN IF NOT EXISTS terms_version text;
