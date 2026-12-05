# Directory distribution (step 20)

Status: **not submitted, and not ready to submit**. This file is the work list. Items marked PHASE 2 need the deployed server, real accounts
or screenshots. Read the current submission and review docs of each directory before ticking anything: they change.

## 0. One setting for two directories

A listed ChatGPT plugin may not show plans, promote upgrades or link to checkout (OpenAI's guidelines, section 5.1). Claude's directory has no such rule here, so the server has one switch:

| `UPGRADE_LINKS` (wrangler var) | Use for | Effect |
| --- | --- | --- |
| `"true"` | the Claude listing, your own clients | limit messages include an upgrade link, `upgrade_plan` exists, `get_my_plan` can show a price |
| `"false"` | the ChatGPT listing | the limits still apply, but no link, no `upgrade_plan` tool, no price, and `/billing/upgrade` answers 404. Limit messages say "ask a company admin to change the plan on the Stockroom website" |

Deploy the ChatGPT listing as its own environment (for example `learn-mcp-step-20-chatgpt`, same code, this var set to `"false"`) so one listing cannot affect the other.

## 1. Pre-flight checklist (from `.claude/skills/build-mcp-app/references/directory-checklist.md`)

| Requirement | Status |
| --- | --- |
| Auth is OAuth (CIMD) or none; no static bearer token | done: Better Auth OAuth with Client ID Metadata Documents |
| Every tool has `annotations.title` and the right hints | done: `instrument.ts` copies each tool's `title`; `test/distribution.test.ts` checks it |
| Tool names are at most 64 characters, snake_case | checked by `test/distribution.test.ts` |
| Widget-only helper tools are hidden from the model (`visibility: ["app"]`) | done (`list_order_form_options`); checked by the test |
| Widget layout: height at most 500px inline, no nested scroll, 44pt touch targets, WCAG-AA contrast in both themes | PHASE 2: check every widget in both themes (the `plan-usage`, `kpi-cards` and `sales-dashboard` screens are new) |
| Theming: transparent body, `color-scheme` meta, host CSS tokens | PHASE 2: confirm each widget's `index.html` has the meta tag and that colours come from `--color-*` variables |
| External links through `app.openLink`, origins declared | none of the widgets links out; Stripe opens from the chat, not a widget |
| 3 to 5 PNG screenshots, 1000px wide or more, cropped to the response | PHASE 2 (list in section 4) |

## 2. Privacy policy and terms (drafts: have them reviewed; not legal advice)

**Privacy policy (draft).** Stockroom is a sales assistant that you connect to Claude or ChatGPT.
*What we store:* your account (name, email), your company's sales records you or your colleagues enter (customers, products, orders), usage counts, an audit log of which tools were used (tool names and argument names, never their values), and your plan.
*What we do not store:* your payment card (Stripe handles it on its own page), your chat history, or your password in readable form.
*Who sees it:* only members of your company. Other companies cannot see your data. Our hosting providers (Cloudflare, Neon) and Stripe process it for us.
*What the AI app sees:* the results of the tools you ask it to use, in your conversation.
*Retention and deletion:* ask a company admin or write to [PHASE 2: support address] and we delete the company's data within [PHASE 2: days].
*Contact:* [PHASE 2].

**Terms (draft).** The service is provided as is for business use. A company admin is responsible for who is a member. Plans renew monthly through Stripe until cancelled; usage limits apply per company per calendar month (UTC). You may not use the service to attack, scrape or overload it. We may suspend a company that does. [PHASE 2: governing law, liability, support hours, refund policy.]

Publish both at stable HTTPS addresses (for example `/privacy` and `/terms` on your own domain) before submitting. [PHASE 2]

## 3. Test account plan for reviewers

Reviewers need to try the connector without your real data and without paying.

| Item | Plan |
| --- | --- |
| Company | one reviewer company named "Reviewer Demo", seeded with the demo sales data (`npm run db:seed`) |
| Accounts | one admin and one member, with passwords you give only through the submission form, rotated after review |
| Plan | Pro, set by hand in a TEST database row so the reviewer sees background work, plus a second company on Free to see a limit message |
| Payment | a Stripe TEST-mode price; give Stripe's published test card number in the instructions; never a real card |
| Reset | a script or a documented SQL statement that restores the demo data and the usage count |
| Instructions | ten example prompts (use `evals/dashboard-prompts.json`), what each should open, and the two limit scenarios |

## 4. Screenshots (PHASE 2, three to five, no prompt text in frame)

1. The sales dashboard (`show_sales_dashboard`).
2. The KPI cards (`get_sales_kpis`).
3. The orders table or the sales chart.
4. The plan and usage screen (`get_my_plan`), at about 60 percent used.
5. (Claude listing only) a limit message with the upgrade link shown in the chat.

## 5. What is still missing before you could submit

- Both policies reviewed and published at HTTPS addresses, and a real support contact.
- The deployed server, the Stripe TEST products and prices, and a tested purchase, a limit and an upgrade in Claude and in ChatGPT (instruction 7).
- Widget layout and theming checked in both themes; the screenshots.
- A custom domain you own (the `workers.dev` address works for testing, but a listing should not depend on it).
- The abuse and rate-limit review in `.claude/skills/build-mcp-app/references/abuse-protection.md` for the public endpoints (`/stripe/webhook`, `/billing/*`).
- The reviewer company and accounts from section 3.
