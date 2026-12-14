# Step 08 notes

**Live server:** https://learn-mcp-step-08.manees7865.workers.dev/mcp

Worker `learn-mcp-step-08`. Sign-in test account: `step8.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "Step8 Tester company" (shared tier) and a plain member of "Acme Distribution" (enterprise tier, its own Neon database `enterprise_acme`).

Resources made for this step (none shared with step 7): D1 `learn-mcp-step-08-auth` (35715526-7aee-428b-958c-5d0fe0479f61), KV namespace a3b4fd4f0e0d4289a7285772dc7d7800, Hyperdrive `HYPERDRIVE` 64db43cf… (shared) and `HYPERDRIVE_ACME` 09b2c92f… (dedicated, query caching off), Neon branches `step-08`, `step-08-dev` and `step-08-test` in project `stockroom-mcp`. The Neon free plan allows 10 branches, so I deleted the four disposable dev and test branches of steps 5 and 6 first (the main step branches stay).

## What I built

- `db/migrations/0008_pgvector_search.sql`: `CREATE EXTENSION vector`, `policy_documents` and `policy_passages` (`embedding vector(1024)`, company in every key, composite foreign key with cascade), `products.description` and `products.description_embedding`, forced row-level security with USING and WITH CHECK, grants to the least-privilege role. `0009_hnsw_indexes.sql` adds the HNSW indexes. Applied to both the shared and the Acme database.
- `src/embed.ts`: `@cf/baai/bge-m3` through the `AI` binding; it fails loudly unless every vector has 1,024 finite numbers. A deterministic hashed bag-of-words embedder (`EMBEDDER=test`) keeps unit tests and CI offline.
- `src/policies.ts`: one passage per numbered rule (the passage keeps its file line number for the citation), limits on size, and `replaceDocument` (delete the old document, insert the new one, one transaction).
- `src/search-tools.ts`: `search_sales_policy` (3 nearest passages, cites document, line and similarity, abstains below the threshold), `find_products` (by meaning, plus a name-word match, see below) and admin-only `add_policy_document` (403 for members). No tool takes a company or user id: the company comes from the verified token and `forTenant` sets it per transaction.
- `policies/data.ts`: sample policies for two companies (standard: 10% without approval; Acme: 5%). `npm run embed` loads and embeds them with the real model.
- `evals/retrieval.json` (12 questions, 6 per company: 5 answerable and 1 off-topic each) and `npm run eval:retrieval`.
- `npm run explain` (EXPLAIN ANALYZE of the search) and `npm run hybrid-check` (words beside meaning).

## Answers to the README prompts

- **Same model for question and passages:** a vector only means something compared with vectors from the same model. A different model has a different space, so distances between a question and passages from two models are meaningless numbers. `embed()` therefore always uses bge-m3 and checks 1,024 numbers.
- **Threshold:** I chose **0.55**. With the real model, the lowest best score of a correctly answered question was 0.723 and the highest best score of an off-topic question was 0.454 (the other was 0.393), so anything between 0.46 and 0.72 separates them; 0.55 leaves room on both sides. The test embedder uses 0.2 (its scores are on a different scale).
- **Retrieval numbers (real model, dev branch):** found in the top three **10 of 10**, correct abstentions **2 of 2**, at thresholds 0.5 and 0.55. With the test embedder in CI: 10 of 10 and 2 of 2 at 0.2. CI fails if either number drops (`test/search.test.ts` runs the same set, and a test also proves that a deliberately worsened retrieval fails the check).
- **Hybrid search:** I tried three product questions with the real model on the demo company. "Salt 800g" and "Tea Leaves 900g" were found by meaning and by words. "1kg ghee" ranked Sugar 1kg (0.61) above Ghee 1kg (0.57) by meaning, while a word match found Ghee 1kg. So the question set showed it helps, and `find_products` now keeps a product when every word of the question is in its name, or when its meaning is close enough. Searching by meaning alone is not enough for codes and sizes.
- **EXPLAIN at this size:** with 15 passages Postgres chose a sequential scan, and it still did when I switched sequential scans off for the transaction (the planner's choice at this size is "read the whole tiny table"). An HNSW index (`vector_cosine_ops`) starts to matter at tens of thousands of rows, when scanning every vector costs more than walking the graph. The index is approximate: it can miss a true neighbour, and a filter on the company is applied after the index returns its candidates, so for large tables I would raise `hnsw.ef_search` or turn on iterative scans. The company filter is also the reason row-level security matters here: the index never decides who may see a row.
- **Cost and storage per thousand passages (estimate, check the Cloudflare pricing page):** one `vector(1024)` is 4 KB (1,024 × 4-byte floats), so 1,000 passages are about 4 MB of vectors, plus the text, plus roughly the same again for an HNSW index: under 10 MB, far below Neon's free 0.5 GB. A rule is about 30 to 60 tokens, so embedding 1,000 passages is about 50,000 tokens, a fraction of a cent on Workers AI bge-m3 and inside the free daily allowance. Each search embeds one short question, so cost per search is tiny.
- **The same question for each company:** asked in ChatGPT (connected as Acme Distribution) the 12% question was answered from Acme's rule, "up to 5% without approval" (Discount Policy, line 3); asked in Claude (connected as the Step8 Tester company) it was answered from the standard rule, "up to 10% without approval" (discounts, line 3). Same words, each company's own rule.

## Client behaviour

- **Claude (claude.ai):** connector "stockroom Step 8" (company: Step8 Tester company). A policy question in my own words ("a new customer wants 12% off their first big order, can I give it without asking my manager?") made Claude call "Search the company's sales policies" and answer with the cited documents and lines (discounts, lines 3, 4, 5 and 7; credit-terms, line 3), saying the cap is 5% for a new customer. The off-topic question about working from home on Fridays made it abstain ("the company's sales policies don't cover it. Please ask your manager"). "Something to sweeten tea" called "Find products by meaning" and returned Sugar 1kg first. Screenshots: `claude.png`, `claude-abstain.png`, `claude-products.png`.
- **ChatGPT (custom MCP plugin "Stockroom Step 08"):** connected as Acme Distribution. Same policy question: it cited the Discount Policy lines 3 and 5 and told me to escalate. Off-topic question: it showed "No policy found" and told me to ask a manager or HR. Screenshots: `chatgpt.png`, `chatgpt-abstain.png`. I did not run the product search in ChatGPT.
- The first ChatGPT sign-in link expired before it was finished and left the plugin without a connection (the plugin showed no permission setting and the model said its actions were unavailable). The plugin page has a **Connect** button, and pressing it started a fresh sign-in, so no delete and re-add was needed this time.
- Both clients paraphrase the policy text, so I treat the citation (document and line) as the proof, not the paraphrase.

## Test results

Final full `npm test` (real Neon test branch, Workers runtime, test embedder): **7 test files passed, 106 tests passed, 0 failed** (about 20 minutes). It includes the cross-tenant search tests for a shared-tier and a dedicated-tier company, the retrieval question set, the forced-RLS matrix over the new tables, and the `add_policy_document` admin, member-403 and size tests. An earlier run had 2 failures that were my own test mistakes (a stale expected table list and a token for the wrong company); I fixed the tests, not the code.

## Known limits

- The embedder is one model; replacing it means re-embedding every passage (the `npm run embed` script and `add_policy_document` do that).
- Search by meaning is approximate, and the threshold of 0.55 was tuned on a small question set (12 questions). A real client needs a bigger set before trusting it.
- ChatGPT's product search was not run, and the Acme-company answer was seen in ChatGPT only (the standard company in Claude only).
- Project defence video: https://youtu.be/BxVJk896zWw (one video covering steps 4, 8, 10, 15 and 18)

## Project defence

Link: _to be added after I record it_

## Submission checklist

- [x] Your fork is synced with the bootcamp repo
- [x] All code for this step is in `step-08-semantic-search-pgvector/` (committed locally and pushed to my fork)
- [x] No secrets are committed (`.dev.vars.example` only, and no Neon connection strings or API tokens)
- [x] The server is deployed to my own Cloudflare account and the `/mcp` URL works
- [x] `evals/retrieval.json` runs in CI, and NOTES.md records found-in-the-top-three, abstentions and the threshold I chose
- [x] Tenant isolation: passages and embeddings are under forced row-level security, and a test proves one company's search never returns another company's passage (shared and dedicated database)
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Project defence recorded and its link added above: https://youtu.be/BxVJk896zWw
- [x] Screenshots are committed in this step's folder (`claude.png`, `chatgpt.png`, plus abstention and product shots), showing a cited policy answer and an abstention in Claude and ChatGPT
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection: the last three lines of this file
- [x] Tagged `step-08-done` and pushed
- [x] Submitted once through the form, or my response there updated

## Reflection

I learned that search by meaning is a measuring problem as much as a building problem: a threshold, a question set and a test that fails when retrieval gets worse tell me more than any one good answer, and a search that can say "the policies don't cover this" is safer than one that always answers.
The hard part was keeping everything inside one company, and keeping the tests offline and fast while the real model only runs remotely; I got past it by setting the company per transaction under forced row-level security and by using a deterministic test embedder in CI and the real model only for the tuning run.
Next I will learn to build a larger question set from real client questions and to turn on the HNSW index settings and iterative scans on my own, to see where search by meaning starts to need them.

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-08`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database and its Hyperdrive configs to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-08-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.
