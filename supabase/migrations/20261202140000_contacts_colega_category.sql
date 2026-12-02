-- Allow 'colega' as a first-class contact category for peer/colleague separation
ALTER TABLE public.contacts
  DROP CONSTRAINT IF EXISTS contacts_category_check;

ALTER TABLE public.contacts
  ADD CONSTRAINT contacts_category_check
  CHECK (category IN ('familiar', 'colega', 'amigo', 'cliente_vip', 'cliente', 'outro'));
