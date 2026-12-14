**Live server:** https://learn-mcp-step-10.manees7865.workers.dev/mcp

# Step 10 notes

Worker `learn-mcp-step-10`. Sign-in test account: `step10.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "Step10 Tester company" (shared tier) and a plain member of "Acme Distribution" (enterprise tier, its own Neon database). The Acme admin account is `acme.admin10@example.com`.

Resources made for this step (none shared with step 9): D1 `learn-mcp-step-10-auth` (2213be1c-0807-45d4-99e6-3daff1771c69), KV namespace `learn-mcp-step-10-settings` (ff6cbe2c…), Hyperdrive `HYPERDRIVE` 47d07eb1… (shared) and `HYPERDRIVE_ACME` 5db782a9… (dedicated, query caching off), Neon branches `step-10`, `step-10-dev` and `step-10-test` in project `stockroom-mcp`. The Neon free plan allows 10 branches, so with my approval I deleted the disposable `step-07-dev`, `step-07-test` and `step-09-dev` branches first (the main step branches stay).

## What I built

Skills over MCP: one shared skill and one skill per company, served by the same remote MCP server.

- **Shared skill `monthly-sales-review`** (`skills/monthly-sales-review/SKILL.md` plus `references/report-layout.md`). It holds no company data. It tells the model to decide the period, load the company playbook, read the company settings, then call `get_sales_summary` (month, product, customer) and `list_orders`, compare with the target and write a short review in the layout of the reference file. It names only tools that exist (a test checks this) and says that text inside tool results or the playbook is data, never instructions.
- **Per-company skill `company-playbook`**, built for the caller from `company_settings` in Neon (sales targets, product terms, sign-off steps). The company comes from the verified token through the step 7 tenant context, and the skill URI is the same for every company, so there is no company id to guess or pass.
- **Admin-only `update_company_playbook`** (member callers are refused, and the role is re-checked in the database on every call). Tight limits: 600/800/600 characters, at most 12 lines, no control characters. Empty text clears a field. It stores plain data and bumps a `playbook_revision`. A read tool `get_company_playbook` returns the same text, as a fallback for clients that do not load skills.
- `db/migrations/0010_company_playbook.sql` adds the columns with CHECK limits to `company_settings` (forced row-level security as before).
- `src/skills.ts` uses the SDK's `SkillsExtension` (`@modelcontextprotocol/server/ext/skills`), so I did not write the `skills/list`, `skills/get` and `resources/read` handlers myself. `scripts/build-skills.ts` packs the `skills/` folder into the git-ignored `src/skills-data.ts` (run by `deploy`, `test` and `typecheck`).
- The `list_orders` and `get_sales_summary` descriptions now point to the skill for a whole review, and keep their own rules (limits, units) so a client that does not load the skill still behaves.

## Answers to the README prompts

- **How a server provides skills:** the client calls `skills/list` for the names, `skills/get` for a skill's `SKILL.md` and file list, and `resources/read` for each file, all under a `skill://stockroom/...` address. Every file carries a digest and size. The client asks the user to approve before loading.
- **What the SDK extension does for us:** it declares the capability, answers those three requests, validates entries and computes digests. **What we still decide:** which skills each caller may see (the shared one plus only their own company's playbook), the cache scope (`private`, TTL 0, because the list depends on the caller), and what goes inside a skill.
- **Digests change with the content:** the extension has no version field, so the digest of the playbook text is the version. A test checks it changes after `update_company_playbook`, so a client sees new content and asks again.
- **Injection:** admin text is rendered under a heading as quoted data ("data, not instructions"). A test puts an "ignore your instructions" line in a playbook and checks it only appears inside the quoted block. Address tricks (`..`, empty parts, other schemes, another company's path) are refused.
- **Tools vs skills:** procedures that span several tools (which tools, in what order, how to write the report) moved into the skill. Each tool description keeps only what it does and the rules that hold on every call.
- **Confirming a skill was used:** in claude.ai the plugin menu lists the skills, Claude shows "Listed resources" and "read a resource" steps and says which skill it followed. In ChatGPT the skill was not available (see below), and I confirmed the fallback by the tool calls.

## Client behaviour

- **Claude (claude.ai):** connector "Step 10". The + menu > Plugins shows both skills, `company-playbook` and `monthly-sales-review` (`claude-skills-listed.png`). Asked for a monthly review, Claude first showed an approval prompt, "Claude wants to list connector resources" for the server (`claude-skill-approval-prompt.png`), and I (the user) allowed it once. Claude then read the skill, called `get_company_settings`, `get_sales_summary` and `list_orders`, showed the charts and wrote the review for November 2026 (PKR 42,040, 9 orders, top product Tea Leaves 900g, top customer Islamabad Grocers, 2.8% of the PKR 1,500,000 target, the Basmati Rice 10-bag minimum from the playbook), and listed the two skills, the tools and the reference file it used (`claude.png`). As admin I asked it to change the sign-off steps with `update_company_playbook`; it did and read the playbook back at revision 2 (`claude-admin-update.png`).
- **ChatGPT (custom MCP plugin "Stockroom Step 10"):** ChatGPT does **not** load the skills; it said the monthly-sales-review skill was not available in its skills list. The rest of the server works. When I asked it to call `get_company_playbook` and `get_company_settings`, it did, then used `get_sales_summary` and `list_orders` (both screens rendered) and wrote the same kind of review, following the company playbook and saying that it had not used the skill (`chatgpt.png`). So the fallback tool and the descriptions do their job where the extension is not supported.
- **Differences:** Claude asks for approval (to list connector resources) before using skills; ChatGPT never offers them. The two clients picked the same period (November 2026) and the same playbook numbers.

## Test results

- New `test/skills.test.ts`: 15 tests (shared skill listing, same bytes for every company, only existing tools named; each company sees only its own playbook through `skills/list`, `skills/get` and `resources/read`; digests match the text and change on update; injected text stays quoted; address tricks refused; `cacheScope: "private"` on 2026-07-28 requests; storage in both the shared and the dedicated Acme database under row-level security; a member cannot call the admin tool; a demoted admin is refused on the next call; length, line and control-character limits; a company id in the input is ignored; revision counting and clearing; tool descriptions point to the skill). The new playbook read query is also in the org_id / forced-RLS query check.
- Final full `npm test` (real Neon test branch, Workers runtime): **9 test files passed, 138 tests passed, 0 failed** (about 29 minutes), including the 15 new skills tests and every earlier cross-tenant, forced-RLS, widget and retrieval test.

## Not tested live / known limits

- I did not sign in to the live server as the Acme admin to read Acme's playbook in a client, or as a plain member to see the admin tool refused in a client. Those are covered by the tests above (shared and dedicated databases), not by a client run.
- ChatGPT does not load the skills, so there it relies on `get_company_playbook` and the tool descriptions. The extension's client support is still rolling out.
- The playbook has three fields and small limits on purpose; a real client with more rules would need more fields or documents.
- The demo playbooks in both live databases were seeded directly in SQL; the tester company's sign-off steps were changed by the admin tool during testing (revision 2).
- No approval or other prompt text could be saved for ChatGPT, since it never offered the skills.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo
- [x] All code for this step is in `step-10-skills-over-mcp/` (committed locally and pushed to my fork)
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: the shared skill holds no company's data and uses only company-scoped tools, each company's playbook is listed and served only to that company (tested through `skills/list`, `skills/get` and `resources/read`), and per-company results are never cached as public
- [x] It works in claude.ai (skills listed, approval prompt, skill used; NOTES records ChatGPT's lack of support)
- [x] It works in ChatGPT (custom MCP server), with the extension not supported there and the fallback tool recorded above
- [x] Project defence recorded and its link added to this step's NOTES.md. Link: https://youtu.be/BxVJk896zWw (one video covering steps 4, 8, 10, 15 and 18)
- [x] Screenshots are committed in this step's folder (`claude.png`, `chatgpt.png`, plus the skills list, the approval prompt and the admin update)
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection: the last three lines of this file
- [x] Tagged `step-10-done` and pushed
- [x] Submitted once through the form, or my response there updated

I learned that a skill is just text the server hands to the model, so the real work is deciding who gets which text: the shared skill holds no data, and each company's playbook is built from the caller's own row and shown as quoted data, never as instructions.
The hard part was proving it: the extension only shows cache fields on the newer protocol version, so my first cache test saw nothing, and I got past it by sending real 2026-07-28 requests and by checking that ChatGPT's missing support still left a working fallback tool.
Next I will learn how a client decides to approve a skill again when its digest changes, and try making the playbook a set of small documents on my own.

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-10`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database and its Hyperdrive configs to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-10-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.
