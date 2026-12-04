-- Step 13, migration 12: durable sales reports (the generate_sales_report Workflow).
--
-- One row per report run. report_id IS the Workflow instance id, so the tools find a run by looking the id up HERE first, under
-- forced row-level security: another company's run id simply does not exist for the caller. The Workflow updates `progress`
-- as it goes (the model reads it through get_report_status) and saves the finished summary as JSON.
CREATE TABLE reports (
  org_id          text        NOT NULL,
  report_id       text        NOT NULL,
  requested_by    text        NOT NULL,
  period_from     date        NOT NULL,
  period_to       date        NOT NULL,
  status          text        NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'cancelled', 'failed')),
  progress        text        NOT NULL DEFAULT 'Starting' CHECK (char_length(progress) <= 200),
  summary         jsonb,
  approved_by     text,
  refused_reason  text CHECK (char_length(refused_reason) <= 300),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id)
);
CREATE INDEX reports_requested_by_idx ON reports (org_id, requested_by, created_at DESC);

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reports
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Create and update a report. No DELETE: a report's history is kept.
GRANT SELECT, INSERT, UPDATE ON reports TO stockroom_app;
