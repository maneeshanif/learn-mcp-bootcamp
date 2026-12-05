-- Step 15, migration 14: events (order.created, sales.threshold_reached).
--
-- `events` is the OUTBOX: a tool writes the event in the same transaction as the change that caused it, so a rolled-back order
-- never leaves an event and a committed order always does. A relay then puts unpublished rows on a queue and sets published_at.
-- It is also the history that list_recent_events reads (the fallback for clients without the Events extension).
CREATE TABLE events (
  org_id       text        NOT NULL,
  event_id     text        NOT NULL,
  event_type   text        NOT NULL CHECK (event_type IN ('order.created', 'sales.threshold_reached')),
  payload      jsonb       NOT NULL,
  created_by   text        NOT NULL,
  request_id   text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, event_id)
);
CREATE INDEX events_unpublished_idx ON events (org_id, created_at) WHERE published_at IS NULL;
CREATE INDEX events_recent_idx ON events (org_id, created_at DESC);

-- One row per (event, webhook subscription): the claim that makes a duplicate delivery harmless.
CREATE TABLE event_deliveries (
  org_id          text        NOT NULL,
  event_id        text        NOT NULL,
  subscription_id text        NOT NULL,
  status          text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts        integer     NOT NULL DEFAULT 1,
  detail          text CHECK (char_length(detail) <= 300),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id, subscription_id),
  FOREIGN KEY (org_id, event_id) REFERENCES events (org_id, event_id)
);

-- Per-company threshold for sales.threshold_reached, and the last month it fired for (so it fires once per month).
CREATE TABLE event_settings (
  org_id             text PRIMARY KEY,
  sales_threshold    numeric(14, 2) NOT NULL CHECK (sales_threshold > 0),
  last_crossed_month text CHECK (last_crossed_month ~ '^[0-9]{4}-[0-9]{2}$'),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE events           ENABLE ROW LEVEL SECURITY;  ALTER TABLE events           FORCE ROW LEVEL SECURITY;
ALTER TABLE event_deliveries ENABLE ROW LEVEL SECURITY;  ALTER TABLE event_deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE event_settings   ENABLE ROW LEVEL SECURITY;  ALTER TABLE event_settings   FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON events           USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON event_deliveries USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON event_settings   USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON events, event_deliveries, event_settings TO stockroom_app;
