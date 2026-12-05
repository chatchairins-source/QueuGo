-- Compare migration history without returning migration statements.
SELECT jsonb_build_object(
  'version_count', count(*),
  'manifest_sha256', encode(sha256(convert_to(
    jsonb_agg(jsonb_build_array(version, statements) ORDER BY version)::text, 'UTF8'
  )), 'hex')
)
FROM supabase_migrations.schema_migrations
HAVING count(*) > 0;
