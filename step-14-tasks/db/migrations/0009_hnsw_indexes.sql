-- Step 8, migration 9: vector indexes (book lesson 19.14).
--
-- At a few dozen passages Postgres reads every row and sorts by distance: exact, and fast enough that it does NOT
-- use these indexes (check with `npm run explain`). An HNSW index starts to matter in the tens of thousands of
-- rows per table, where reading them all gets slow. The price: it is APPROXIMATE (it may miss a true nearest
-- neighbour), it takes memory and slows writes down.
--
-- Row-level security and the company filter (`WHERE org_id = $1`) are applied to what the index returns. With
-- many companies in one table an index scan can return few rows for a small company; if that happens, turn on
-- pgvector's iterative scan (`SET LOCAL hnsw.iterative_scan = relaxed_order`) inside the search transaction.
CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw ON products USING hnsw (description_embedding vector_cosine_ops);
