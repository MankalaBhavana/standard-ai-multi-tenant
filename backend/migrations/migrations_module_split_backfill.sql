-- Pre-booking, Employee Management and Branding & Templates became separately licensable modules.
-- Keep today's behaviour for hospitals / users that already have a restricted list.
DO $$
BEGIN
  -- Migrations are re-run on every start; this backfill must happen exactly once.
  IF EXISTS (SELECT 1 FROM schema_migrations WHERE name = 'migrations_module_split_backfill.sql') THEN
    RETURN;
  END IF;
  IF to_regclass('hospitals') IS NOT NULL THEN
    UPDATE hospitals SET enabled_modules = (
      SELECT jsonb_agg(DISTINCT e) FROM jsonb_array_elements_text(
        enabled_modules::jsonb || '["employees","branding"]'::jsonb
        || CASE WHEN jsonb_exists(enabled_modules::jsonb, 'patients') THEN '["pre-booking"]'::jsonb ELSE '[]'::jsonb END
      ) AS e)::text
    WHERE enabled_modules IS NOT NULL AND enabled_modules ~ '^\s*\[.*\]\s*$';
  END IF;
  IF to_regclass('users') IS NOT NULL THEN
    UPDATE users SET module_access = (module_access::jsonb || '["pre-booking"]'::jsonb)::text
    WHERE CASE WHEN module_access ~ '^\s*\[.*\]\s*$'
               THEN jsonb_exists(module_access::jsonb, 'patients') AND NOT jsonb_exists(module_access::jsonb, 'pre-booking')
               ELSE false END;
  END IF;
END $$;
