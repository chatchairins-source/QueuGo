-- Metadata only. Run with a read-only transaction and search_path=pg_catalog.
-- Never select migration statements, customer rows or un-hashed definitions.
WITH rel AS (
 SELECT c.*, n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN ('public','qg_private','queuego_private')
 AND c.relkind IN ('r','p','v','m','f','S')
 AND (
   c.relname ~* '(order|payment|credit|cash|refund|receipt|stock|dispatch|rider_offer|deliver|ledger|wallet|settlement|gp_|notification|rider_profile)'
   -- Shared stock and the generic reservation ledger used by Pilot cancellation.
   OR (n.nspname = 'public' AND c.relname IN ('products','pos_inventory_reservations'))
 )
), fn AS (
 SELECT p.*, n.nspname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname IN ('public','qg_private','queuego_private') AND p.prokind IN ('f','p')
 AND (p.proname ~* '(order|payment|credit|cash|refund|receipt|stock|dispatch|rider_offer|deliver|ledger|wallet|settlement|gp_|notification|rider_claim|timeout|no_rider)'
 OR EXISTS(SELECT 1 FROM pg_trigger t JOIN rel r ON r.oid=t.tgrelid WHERE t.tgfoid=p.oid AND NOT t.tgisinternal)
 OR EXISTS(
   SELECT 1 FROM pg_depend d
   JOIN pg_policy policy ON policy.oid=d.objid
   JOIN rel r ON r.oid=policy.polrelid
   WHERE d.classid='pg_policy'::regclass
     AND d.refclassid='pg_proc'::regclass
     AND d.refobjid=p.oid
 ))
), objects AS (
 SELECT 'rls'::text kind, nspname||'.'||relname AS object_key,
 jsonb_build_array(relrowsecurity,relforcerowsecurity,pg_get_userbyid(relowner)) AS payload FROM rel WHERE relkind IN ('r','p')
 UNION ALL
 SELECT 'rls',r.nspname||'.'||r.relname||':'||p.polname,
 jsonb_build_array(p.polcmd,p.polpermissive,
 (SELECT jsonb_agg(CASE WHEN x=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x) END ORDER BY CASE WHEN x=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x) END) FROM unnest(p.polroles) x),
 pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid))
 FROM pg_policy p JOIN rel r ON r.oid=p.polrelid
 UNION ALL
 SELECT 'privileges',r.nspname||'.'||r.relname,
 jsonb_build_array(pg_get_userbyid(r.relowner),
 (SELECT jsonb_agg(jsonb_build_array(pg_get_userbyid(a.grantor),CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
 ORDER BY pg_get_userbyid(a.grantor),CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
 FROM aclexplode(coalesce(r.relacl,acldefault(CASE WHEN r.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,r.relowner))) a))
 FROM rel r
 UNION ALL
 SELECT 'privileges',r.nspname||'.'||r.relname||':column:'||a.attname,
 (SELECT jsonb_agg(jsonb_build_array(pg_get_userbyid(x.grantor),CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END,x.privilege_type,x.is_grantable)
 ORDER BY pg_get_userbyid(x.grantor),CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END,x.privilege_type,x.is_grantable) FROM aclexplode(a.attacl) x)
 FROM pg_attribute a JOIN rel r ON r.oid=a.attrelid WHERE a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
 UNION ALL
 SELECT 'privileges','schema:'||n.nspname,
 jsonb_build_array(pg_get_userbyid(n.nspowner),
 (SELECT jsonb_agg(jsonb_build_array(pg_get_userbyid(a.grantor),CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
 ORDER BY pg_get_userbyid(a.grantor),CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
 FROM aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a))
 FROM pg_namespace n WHERE n.nspname IN ('public','qg_private','queuego_private')
 UNION ALL
 SELECT 'functions',f.nspname||'.'||f.proname||'('||pg_get_function_identity_arguments(f.oid)||')',
 jsonb_build_array(pg_get_functiondef(f.oid),pg_get_userbyid(f.proowner),f.prosecdef,f.proconfig)
 FROM fn f
 UNION ALL
 SELECT 'privileges','function:'||f.nspname||'.'||f.proname||'('||pg_get_function_identity_arguments(f.oid)||')',
 jsonb_build_array(pg_get_userbyid(f.proowner),
 (SELECT jsonb_agg(jsonb_build_array(pg_get_userbyid(a.grantor),CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
 ORDER BY pg_get_userbyid(a.grantor),CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
 FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a))
 FROM fn f
 UNION ALL
 SELECT 'columns',r.nspname||'.'||r.relname||':'||a.attname,
 jsonb_build_array(a.attnum,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity,a.attgenerated,
 CASE WHEN a.attcollation=0 THEN NULL ELSE (SELECT jsonb_build_array(n.nspname,c.collname)
 FROM pg_collation c JOIN pg_namespace n ON n.oid=c.collnamespace WHERE c.oid=a.attcollation) END,
 pg_get_expr(d.adbin,d.adrelid,false))
 FROM pg_attribute a JOIN rel r ON r.oid=a.attrelid
 LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
 WHERE a.attnum>0 AND NOT a.attisdropped
 UNION ALL
 SELECT 'constraints',r.nspname||'.'||r.relname||':'||c.conname,
 jsonb_build_array(c.contype,c.convalidated,c.condeferrable,c.condeferred,pg_get_constraintdef(c.oid,false))
 FROM pg_constraint c JOIN rel r ON r.oid=c.conrelid
 UNION ALL
 SELECT 'indexes',r.nspname||'.'||r.relname||':'||idx.relname,
 jsonb_build_array(i.indisunique,i.indisprimary,i.indisvalid,i.indisready,i.indislive,i.indisreplident,pg_get_indexdef(i.indexrelid))
 FROM pg_index i JOIN rel r ON r.oid=i.indrelid JOIN pg_class idx ON idx.oid=i.indexrelid
 UNION ALL
 -- Compare sequence configuration only. Runtime counters are data.
 SELECT 'sequences',r.nspname||'.'||r.relname,
 jsonb_build_array(format_type(s.seqtypid,NULL),s.seqstart,s.seqincrement,
                   s.seqmax,s.seqmin,s.seqcache,s.seqcycle)
 FROM rel r JOIN pg_sequence s ON s.seqrelid=r.oid
 UNION ALL
 SELECT 'views',r.nspname||'.'||r.relname,
 jsonb_build_array(r.relkind,pg_get_viewdef(r.oid,false),
 (SELECT jsonb_agg(opt ORDER BY opt) FROM unnest(r.reloptions) AS options(opt)))
 FROM rel r WHERE r.relkind IN ('v','m')
 UNION ALL
 SELECT 'triggers',r.nspname||'.'||r.relname||':'||t.tgname,
 jsonb_build_array(t.tgenabled,pg_get_triggerdef(t.oid,false))
 FROM pg_trigger t JOIN rel r ON r.oid=t.tgrelid WHERE NOT t.tgisinternal
)
SELECT kind,encode(sha256(convert_to(object_key,'UTF8')),'hex') AS object_digest,
encode(sha256(convert_to(coalesce(payload::text,'null'),'UTF8')),'hex') AS definition_digest
FROM objects ORDER BY kind,object_digest;
