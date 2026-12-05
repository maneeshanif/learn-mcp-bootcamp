-- Step 8, migration 8: search by meaning with pgvector (book lessons 19.13 and 19.14).
--
-- Passages and their embeddings live in the SAME database, with the SAME forced row-level security as every
-- other business table. So search by meaning adds no new way for one company to see another's documents.
--
-- The extension must be created by the OWNER role (this migration runs as the owner), never by the Worker's
-- connector role. The connector only reads and writes rows: using the `vector` type and the <=> operator needs
-- no extra right, because an extension's types and functions are usable by everyone.
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per document of a company, such as "returns".
CREATE TABLE policy_documents (
  org_id      text        NOT NULL,
  document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  title       text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule. `line` is the line of the document the rule starts on, so every answer can cite it.
-- vector(1024) matches the bge-m3 model: a vector of any other length is refused by Postgres.
-- The company is in the key and in the foreign key, so a passage can only belong to its own company's document.
CREATE TABLE policy_passages (
  org_id      text         NOT NULL,
  document_id text         NOT NULL,
  line        integer      NOT NULL CHECK (line >= 1),
  content     text         NOT NULL CHECK (length(content) BETWEEN 1 AND 1000),
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Product descriptions, found by meaning ("something to sweeten tea"). The embedding is empty until
-- `npm run embed` (or a later tool) fills it, so search skips products that have none yet.
ALTER TABLE products ADD COLUMN description text;
ALTER TABLE products ADD COLUMN description_embedding vector(1024);

-- One plain sentence per sample product of the demo company. New companies get them when they are seeded from it.
UPDATE products SET description = CASE name
  WHEN 'Basmati Rice 5kg'     THEN 'Aged long-grain basmati rice in a 5 kg bag, for biryani, pulao and everyday cooking.'
  WHEN 'Chickpeas 1kg'        THEN 'Dried chickpeas in a 1 kg pack, for curries, chana chaat and hummus.'
  WHEN 'Ghee 1kg'             THEN 'Pure clarified butter in a 1 kg tin, for frying, sweets and flavouring dal.'
  WHEN 'Mango Juice 1L'       THEN 'Sweet chilled mango juice in a 1 litre carton, a fruit drink for the shop fridge.'
  WHEN 'Mineral Water 1.5L'   THEN 'Bottled drinking water, 1.5 litres, for customers who want a plain cold drink.'
  WHEN 'Red Lentils 1kg'      THEN 'Split red lentils in a 1 kg pack that cook in minutes, for soup and masoor dal.'
  WHEN 'Salt 800g'            THEN 'Fine iodised table salt in an 800 g pack, for seasoning food and preserving pickles.'
  WHEN 'Sugar 1kg'            THEN 'White granulated sugar in a 1 kg pack, to sweeten tea, coffee and desserts.'
  WHEN 'Sunflower Oil 1L'     THEN 'Light cooking oil in a 1 litre bottle, for frying and everyday cooking.'
  WHEN 'Tea Leaves 900g'      THEN 'Strong black tea leaves in a 900 g pack, for brewing a hot cup of chai.'
  WHEN 'Wheat Flour 10kg'     THEN 'Whole wheat flour in a 10 kg sack, for rotis, parathas and baking bread.'
  WHEN 'Green Tea 100 bags'   THEN 'Light, mild green tea in a box of 100 tea bags, a calming hot drink without milk.'
END
WHERE org_id = 'org_demo';

-- Row-level security, exactly like step 6: ENABLE, FORCE, and a policy with both USING and WITH CHECK.
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_passages
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector (the Worker) reads and writes rows, as on every business table. Nothing more.
GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_app;

-- Row-level security does not apply to TRUNCATE, so nobody gets the right (see migration 5).
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON policy_documents, policy_passages FROM %I', current_user);
END
$$;
