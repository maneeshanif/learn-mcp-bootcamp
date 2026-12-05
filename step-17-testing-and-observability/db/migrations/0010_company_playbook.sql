-- Step 10, migration 10: the company playbook (book lesson 20.11).
--
-- Three short, plain-text fields an admin writes for THEIR company: its sales targets, its product terms and its
-- sign-off steps. The server turns them into the per-company skill "company-playbook". They live in the same
-- company_settings row as the other settings, so they already sit under forced row-level security
-- (USING and WITH CHECK on app.tenant_id) and a connector role that cannot bypass it.
--
-- The text is DATA, never instructions: the server quotes it inside the skill (src/skills.ts). The length limits are
-- enforced here as well as in the tool, so a bug in one cannot let a huge or empty-by-accident value through.
ALTER TABLE company_settings
  ADD COLUMN sales_targets        text NOT NULL DEFAULT '' CHECK (char_length(sales_targets)  <= 600),
  ADD COLUMN product_terms        text NOT NULL DEFAULT '' CHECK (char_length(product_terms)  <= 800),
  ADD COLUMN sign_off_steps       text NOT NULL DEFAULT '' CHECK (char_length(sign_off_steps) <= 600),
  -- Bumped on every playbook change, so the skill's text (and with it the file digests) changes when the playbook does.
  ADD COLUMN playbook_revision    integer     NOT NULL DEFAULT 0,
  ADD COLUMN playbook_updated_by  text,
  ADD COLUMN playbook_updated_at  timestamptz;
