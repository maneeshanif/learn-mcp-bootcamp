-- Step 12, migration 11: bulk order imports through a queue (book lesson 17.4 and the Cloudflare Queues docs).
--
-- `imports` is one row per import a user started. `import_rows` is one row per CSV row that has been dealt with (saved or
-- refused). The queue delivers a message at least once, so the consumer claims each row by inserting it here with
-- ON CONFLICT DO NOTHING: a retried message finds its rows already claimed and does nothing, so a duplicate order can
-- never be created. Both tables sit under forced row-level security like every business table.
CREATE TABLE imports (
  org_id          text        NOT NULL,
  import_id       text        NOT NULL,
  started_by      text        NOT NULL,
  status          text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'finished', 'refused', 'failed')),
  total_rows      integer     NOT NULL CHECK (total_rows BETWEEN 1 AND 2000),
  rows_done       integer     NOT NULL DEFAULT 0 CHECK (rows_done >= 0),
  rows_failed     integer     NOT NULL DEFAULT 0 CHECK (rows_failed >= 0),
  -- Why the whole import was stopped (for example the user lost the right to import), in words the model can pass on.
  refused_reason  text CHECK (char_length(refused_reason) <= 300),
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE import_rows (
  org_id     text    NOT NULL,
  import_id  text    NOT NULL,
  row_no     integer NOT NULL CHECK (row_no >= 1),
  status     text    NOT NULL CHECK (status IN ('done', 'failed')),
  -- For a failed row: what was wrong, so the user can fix the CSV. For a done row: the order that was saved.
  detail     text    CHECK (char_length(detail) <= 300),
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id)
);

ALTER TABLE imports     ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports     FORCE  ROW LEVEL SECURITY;
ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON import_rows
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Create, read and update an import; add rows. No DELETE: an import's history is kept.
GRANT SELECT, INSERT, UPDATE ON imports     TO stockroom_app;
GRANT SELECT, INSERT         ON import_rows TO stockroom_app;
