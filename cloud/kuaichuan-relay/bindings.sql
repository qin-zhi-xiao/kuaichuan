-- CloudBase Run uses its managed identity. No client role has table access.
BEGIN;
CREATE SCHEMA kc_private;
REVOKE ALL ON SCHEMA kc_private FROM PUBLIC, anon, authenticated;
CREATE TABLE kc_private.bindings (
  code text PRIMARY KEY,
  secret_hash text NOT NULL,
  owner text NOT NULL DEFAULT '',
  owner_name text NOT NULL DEFAULT '',
  revision bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX kc_binding_owner ON kc_private.bindings(owner) WHERE owner <> '';
REVOKE ALL ON kc_private.bindings FROM PUBLIC, anon, authenticated;
ALTER TABLE kc_private.bindings ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.kc_binding_v1(operation text, args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $kc$
DECLARE
  device text := args->>'code';
  result jsonb;
BEGIN
  IF operation = 'check' THEN
    RETURN '{"version":1}'::jsonb;
  END IF;
  IF operation = 'list' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('deviceCode', b.code, 'owner', b.owner,
      'ownerName', b.owner_name, 'revision', b.revision::text)), '[]'::jsonb)
      INTO result FROM kc_private.bindings b
      WHERE b.owner <> '' AND b.owner = args->>'owner';
    RETURN result;
  END IF;
  IF device IS NULL OR length(device) NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'invalid device';
  END IF;
  IF operation = 'register' THEN
    INSERT INTO kc_private.bindings AS b (code,secret_hash) VALUES (device,args->>'hash')
      ON CONFLICT (code) DO UPDATE SET code=excluded.code
      WHERE b.secret_hash=excluded.secret_hash;
    IF NOT FOUND THEN RETURN '{"row":null}'::jsonb; END IF;
  ELSIF operation = 'claim' THEN
    UPDATE kc_private.bindings SET owner=args->>'owner', owner_name=args->>'nick',
      revision=revision+1 WHERE code=device AND revision=(args->>'revision')::bigint AND owner='';
    RETURN jsonb_build_object('changed', FOUND);
  ELSIF operation = 'release' THEN
    UPDATE kc_private.bindings SET owner='', owner_name='', revision=revision+1
      WHERE code=device AND owner=args->>'owner' AND revision=(args->>'revision')::bigint;
    RETURN jsonb_build_object('changed', FOUND);
  ELSIF operation = 'rename' THEN
    UPDATE kc_private.bindings SET owner_name=args->>'nick'
      WHERE code=device AND owner=args->>'owner' AND owner<>'';
    RETURN jsonb_build_object('changed', FOUND);
  ELSIF operation IS DISTINCT FROM 'get' THEN
    RAISE EXCEPTION 'unknown binding operation';
  END IF;
  SELECT jsonb_build_object('deviceCode', b.code, 'owner', b.owner, 'ownerName', b.owner_name,
    'revision', b.revision::text) INTO result FROM kc_private.bindings b WHERE b.code=device;
  RETURN jsonb_build_object('row', result);
END
$kc$;
REVOKE EXECUTE ON FUNCTION public.kc_binding_v1(text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kc_binding_v1(text,jsonb) TO service_role;
COMMIT;
