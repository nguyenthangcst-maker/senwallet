CREATE TABLE public.sen_ledger (
  id int PRIMARY KEY,
  doc jsonb NOT NULL,
  version bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.sen_ledger TO service_role;
ALTER TABLE public.sen_ledger ENABLE ROW LEVEL SECURITY;
-- No policies: only server code with the service role reads or writes the ledger.

CREATE OR REPLACE FUNCTION public.sen_save(_id int, _doc jsonb, _expected bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v bigint;
BEGIN
  IF _expected = 0 THEN
    INSERT INTO sen_ledger(id, doc, version) VALUES (_id, _doc, 1) ON CONFLICT (id) DO NOTHING RETURNING version INTO v;
  ELSE
    UPDATE sen_ledger SET doc = _doc, version = version + 1, updated_at = now()
    WHERE id = _id AND version = _expected RETURNING version INTO v;
  END IF;
  RETURN v;
END $$;
REVOKE EXECUTE ON FUNCTION public.sen_save(int, jsonb, bigint) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sen_save(int, jsonb, bigint) TO service_role;