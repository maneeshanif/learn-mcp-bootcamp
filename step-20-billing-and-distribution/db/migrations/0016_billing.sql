-- Step 20, migration 16: plans and Stripe billing (TEST MODE only).
--
-- Billing is a platform fact, not company data: it lives in the SHARED database for every company, including one with its own
-- dedicated database (the migration also runs there, but nothing reads those copies). All three tables carry org_id and have
-- FORCED row-level security like every business table.

-- One row per company. No row means the free plan.
CREATE TABLE billing_accounts (
  org_id                 text PRIMARY KEY,
  plan                   text   NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'business')),
  status                 text   NOT NULL DEFAULT 'none' CHECK (status IN ('none', 'active', 'past_due', 'canceled')),
  stripe_customer_id     text,
  stripe_subscription_id text,
  -- The Stripe `created` time (seconds) of the newest event applied. An older event never overwrites a newer one.
  last_event_at          bigint NOT NULL DEFAULT 0,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX billing_accounts_subscription_idx ON billing_accounts (stripe_subscription_id) WHERE stripe_subscription_id IS NOT NULL;

-- The Checkout sessions THIS server created, and for which company. The webhook finds the company here, never in metadata.
CREATE TABLE billing_checkouts (
  org_id     text NOT NULL,
  session_id text NOT NULL,
  plan       text NOT NULL CHECK (plan IN ('pro', 'business')),
  started_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, session_id),
  UNIQUE (session_id)
);

-- Every Stripe event that was applied (or ignored as old), once. A second delivery of the same event_id inserts nothing.
CREATE TABLE billing_events (
  org_id       text NOT NULL,
  event_id     text NOT NULL,
  type         text NOT NULL,
  stripe_time  bigint NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id)
);

ALTER TABLE billing_accounts  ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_accounts  FORCE  ROW LEVEL SECURITY;
ALTER TABLE billing_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_checkouts FORCE  ROW LEVEL SECURITY;
ALTER TABLE billing_events    ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_events    FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON billing_accounts  USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON billing_checkouts USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON billing_events    USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON billing_accounts TO stockroom_app;
GRANT SELECT, INSERT         ON billing_checkouts TO stockroom_app;
GRANT SELECT, INSERT         ON billing_events    TO stockroom_app;

-- The webhook arrives with NO signed-in user, so there is no company to set yet, and row-level security would hide every row.
-- These two functions are the ONLY way around that, and each does one narrow thing: given a Stripe id that only a row we
-- wrote can match, return the company it belongs to (or nothing). They return no other column. SECURITY DEFINER runs them as
-- the table owner, so they can read past the policy; the fixed search_path stops a planted object from changing what they read.
CREATE FUNCTION billing_company_for_session(p_session text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT org_id FROM billing_checkouts WHERE session_id = p_session $$;
CREATE FUNCTION billing_company_for_subscription(p_subscription text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT org_id FROM billing_accounts WHERE stripe_subscription_id = p_subscription $$;
REVOKE ALL ON FUNCTION billing_company_for_session(text)      FROM PUBLIC;
REVOKE ALL ON FUNCTION billing_company_for_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_company_for_session(text)      TO stockroom_app;
GRANT EXECUTE ON FUNCTION billing_company_for_subscription(text) TO stockroom_app;
