-- Step 7, migration 7: per-company settings and limits (book lesson 19.11).
--
-- One row per company, with defaults, so a company that never changed anything still has settings.
-- The same table, with the same row-level security as every business table, is created in the shared database
-- and in every dedicated tenant database (`npm run db:migrate:all`).
CREATE TABLE company_settings (
  org_id                  text PRIMARY KEY,
  -- ISO 4217 code such as PKR, USD, EUR.
  currency                text          NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
  -- 1 = January ... 12 = December: the month the company's financial year starts.
  fiscal_year_start_month integer       NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  -- Orders at or above this amount (in the company's currency) count as large. 0 = no threshold.
  sales_threshold         numeric(14,2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_by              text,
  updated_at              timestamptz   NOT NULL DEFAULT now()
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Read, create and change a row. No DELETE: a company's settings are never removed by the server.
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
