-- Step 14, migration 13: a sales report can also run as an MCP task.
--
-- A task is a handle to the same Workflow run as in step 13, so it lives in the same `reports` table (task id = report id =
-- Workflow instance id). The task needs three more things: a status for "waiting for the user's answer" (input_required) and for
-- "finished, no approval needed" (completed), counters so progress can say "page 3 of 8", and the question being asked.
ALTER TABLE reports DROP CONSTRAINT reports_status_check;
ALTER TABLE reports ADD CONSTRAINT reports_status_check
  CHECK (status IN ('running', 'input_required', 'awaiting_approval', 'completed', 'published', 'refused', 'expired', 'cancelled', 'failed'));

ALTER TABLE reports ADD COLUMN with_approval boolean NOT NULL DEFAULT true;
ALTER TABLE reports ADD COLUMN pages_total   integer CHECK (pages_total >= 0);
ALTER TABLE reports ADD COLUMN pages_done    integer NOT NULL DEFAULT 0 CHECK (pages_done >= 0);
ALTER TABLE reports ADD COLUMN input_prompt  text CHECK (char_length(input_prompt) <= 500);
-- No new GRANT is needed: stockroom_app already has SELECT, INSERT and UPDATE on the table, and the policy still covers every row.
