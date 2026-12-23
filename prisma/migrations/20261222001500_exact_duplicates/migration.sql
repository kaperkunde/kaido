-- Exact duplicates are found without a model (lib/core/intake/exact.ts). Two
-- texts are the same when they differ only in whitespace, line endings or
-- Unicode form.
CREATE FUNCTION "report_text_key"("value" text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT btrim(regexp_replace(normalize("value", NFC), '[[:space:]]+', ' ', 'g'), ' ') $$;

-- Over the rows there already are, and kept by Postgres when a text is edited.
CREATE INDEX "Report_appId_textKey_idx" ON "Report" ("appId", md5("report_text_key"("text")));
