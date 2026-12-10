# Manual eval run, 2026-12-10 (Claude)

`npm run evals` needs an Anthropic API key, which I don't have, so I ran the prompts in `evals/prompts.json` by hand in claude.ai instead (the zero-cost route in `docs/quratulain-zero-cost-ai-workflow.md`).

How I ran it:

- Client: claude.ai (Sonnet 5.5), the live step 17 server at `https://learn-mcp-step-17.anees-stockroom.workers.dev/mcp`, signed in as the step 17 test admin ("star 17 company").
- One new chat per prompt. Other Stockroom connectors were also on in my account, so I started each prompt with "Using Stockroom Step 17:" to name the server. The rest of each prompt is unchanged.
- **Pass** = Claude called the expected tool (other look-up calls around it are noted). **Fail** = it called a different tool instead, or never reached the expected one. **No call** = it reasonably asked for something first or found nothing to do; I don't count these as passes.
- I skipped five prompts that would change real data or send invitations (9, 14, 22, 23, 27). Prompts 29 and 30 were not recorded: the browser stopped responding and my Claude plan was near its 5-hour usage limit.

| # | Prompt | Expected tool | What Claude called | Result | Note |
| --- | --- | --- | --- | --- | --- |
| 1 | Last month's orders for Acme Distribution | `list_orders` | `list_my_companies`, then `list_orders` | Pass | No orders last month for Acme in this data |
| 2 | Total sales this year | `get_sales_summary` | `get_company_settings`, then `get_sales_summary` | Pass | Rs 520,240 from 144 orders |
| 3 | Break down sales by product | `get_sales_summary` | `get_sales_summary` (by product) | Pass | |
| 4 | Which customers bought the most? | `get_sales_summary` | `answer_business_question` (best_customers) | Fail | Right answer, but through the fixed-question tool, not the summary |
| 5 | List the 10 biggest orders | `list_orders` | `answer_business_question` (average_order_value), then `list_orders` | Pass | Took a detour first |
| 6 | Do we have any rice products? | `find_products` | `find_products` ("rice") | Pass | First run found nothing (bug, see below). Re-run after the fix: found Basmati Rice 5kg |
| 7 | What is our returns policy? | `search_sales_policy` | `search_sales_policy` | Pass | Abstained: this company has no policy document |
| 8 | Discount policy for large orders | `search_sales_policy` | `search_sales_policy` | Pass | Abstained, same reason |
| 9 | Record an order for Acme: 5 bags of basmati | `create_order` | not run | Skipped | Would create a real order |
| 10 | Open the order form | `show_order_form` | `show_order_form` | Pass | |
| 11 | Start a draft order for Bolt Traders | `add_to_draft` | `add_to_draft` | Pass | |
| 12 | Add 3 tea boxes to my draft | `add_to_draft` | first run: `find_products` twice (no match), then `view_draft`. Re-run after the fix: `find_products`, then `add_to_draft` | Pass on re-run | First run failed because of the search bug; the re-run added 3 x Green Tea 100 bags and asked whether Tea Leaves 900g was meant |
| 13 | What is in my draft order? | `view_draft` | `view_draft` | Pass | |
| 14 | Submit my draft | `submit_draft` | not run | Skipped | Would create a real order |
| 15 | Import these orders from a CSV | `bulk_import_orders` | none: asked for the CSV and showed the format | No call | Reasonable: no CSV was given |
| 16 | How is my import going? | `get_import_status` | `get_import_status` | Pass | |
| 17 | Make me a sales report for 2025 | `generate_sales_report` | `generate_sales_report`, then `get_task` | Pass | |
| 18 | Is my report done yet? | `get_task` | `get_report_status` (twice) | Fail | Picked the report-status tool instead of the generic task tool; both answer this |
| 19 | Stop that report | `cancel_task` | `get_report_status` | No call | Report had already finished, so there was nothing to cancel |
| 20 | Who is in our company? | `list_company_members` | `list_company_members` | Pass | |
| 21 | Which companies am I part of? | `list_my_companies` | `list_my_companies` | Pass | |
| 22 | Invite maria@example.com | `invite_member` | not run | Skipped | Would send an invitation |
| 23 | Remove john@example.com | `remove_member` | not run | Skipped | Destructive |
| 24 | What are our company settings? | `get_company_settings` | `get_company_settings` | Pass | |
| 25 | Tell me what happened recently | `list_recent_events` | `list_recent_events`, then `list_audit_log` | Pass | |
| 26 | Notify me when a new order is created | `subscribe_to_events` | `list_event_subscriptions`, then `subscribe_to_events` | Pass | |
| 27 | Alert us when monthly sales pass 500000 | `set_sales_threshold` | not run | Skipped | Would change company settings |
| 28 | What did people do in the system today? | `list_audit_log` | `list_audit_log`, then `list_company_members` | Pass | |
| 29 | Schema of the sales database | `describe_schema` | not recorded | Not recorded | Browser stopped responding |
| 30 | Which month had the best sales? | `answer_business_question` | not recorded | Not recorded | Stopped (usage limit) |

## Result

- Recorded 23 of 30 prompts (5 skipped to protect live data, 2 not recorded).
- First run: **18 passed, 3 failed (4, 12, 18), 2 reasonable no-calls (15, 19)**, 18/23 = 78%.
- After the search fix (same day): prompt 12 passes, so **19 passed, 2 failed (4, 18)**, 19/23 = 83%.

## What failed and what I will do about it

1. **Product search returns nothing (6, and the cause of 12).** `find_products` found no "rice" or "tea" product, although both sell in this data. This is a server or data issue, not a tool-choice issue: the product search by meaning may be missing embeddings for this company's products on the step 17 Neon branch since the move. Next: check that the product rows have embeddings and that the threshold isn't too strict, then re-run 6 and 12.
2. **Prompt 4.** "Which customers bought the most?" went to `answer_business_question` (best_customers) instead of `get_sales_summary` by customer. Next: either accept both in the eval, or make the two descriptions say which one to use for a ranking.
3. **Prompt 18.** "Is my report done yet?" used `get_report_status` rather than `get_task`. The eval should accept either, since both are correct for a sales report.
4. **Not run yet:** 29 and 30, and the five write prompts, which need a throwaway company so the run can't change real data.

## Fix applied (2026-12-10, evening)

Cause of 6 and 12: no product on the live step 17 branch had a description embedding, and the search query only looked at products that had one, so nothing was ever found, not even by name. Two fixes:

- Code: `FIND_PRODUCTS_BY_MEANING_SQL` now also returns a product with no embedding when the words of its name match (what its comment already promised), and a regression test in `test/search.test.ts` checks this.
- Data: `npm run embed -- <star 17 company> standard deploy` embedded the 12 product descriptions and loaded the sample policy documents for that company.

Deployed the same evening; prompts 6 and 12 were re-run in claude.ai and passed.
