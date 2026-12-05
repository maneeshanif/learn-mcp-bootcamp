-- Step 16, migration 15: the audit log of tool calls.
--
-- One row per tool call: who (user), which tool, when, and how it ended. It stores the NAMES of the arguments, never their
-- values, and never secrets or personal data (the README asks for "never secrets or full personal data"). It is APPEND-ONLY:
-- the connector role may read and add rows but not change or delete them, so a compromised tool cannot hide its tracks.
CREATE TABLE audit_log (
  org_id     text        NOT NULL,
  audit_id   bigint      GENERATED ALWAYS AS IDENTITY,
  user_id    text        NOT NULL,
  tool       text        NOT NULL CHECK (char_length(tool) <= 80),
  outcome    text        NOT NULL CHECK (outcome IN ('ok', 'error', 'denied', 'confirmation_requested')),
  arg_names  text[]      NOT NULL DEFAULT '{}',
  request_id text        NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, audit_id)
);
CREATE INDEX audit_log_recent_idx ON audit_log (org_id, at DESC);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Append-only: no UPDATE, no DELETE for the role the Worker uses.
GRANT SELECT, INSERT ON audit_log TO stockroom_app;
