# Manual eval run, 2026-12-10 (Claude)

`npm run evals:inventory` needs an Anthropic API key, which I don't have, so I ran the prompts in `evals/inventory-prompts.json` by hand in claude.ai instead (the zero-cost route in `docs/quratulain-zero-cost-ai-workflow.md`).

How I ran it:

- Client: claude.ai (Sonnet 5.5), the live production server `stockroom step 21`, signed in as the demo pharmacy's admin.
- One new chat per prompt. Other Stockroom connectors (steps 16 to 20) were also switched on in my account, so I started each prompt with "Using Stockroom Step 21:" to name the server. The rest of each prompt is unchanged.
- **Pass** = Claude called the expected tool for the request (other look-up calls around it are noted). **Blocked** = the run stopped before any tool call (a Claude permission prompt I did not answer). I count blocked runs as not passed.
- I skipped three prompts that would change live stock or create more purchase orders (14, 17, 18). Prompt 13 did create a real purchase order in the demo data, see the note.

| # | Prompt (short) | Expected tool | What Claude called | Result | Note |
| --- | --- | --- | --- | --- | --- |
| 1 | What is running low today? | `list_stock` | `list_stock` | Pass | |
| 2 | How much paracetamol 500 left? | `list_stock` | `list_stock` | Pass | |
| 3 | Show me the full stock list | `list_stock` | `list_stock` | Pass | 24 items, 5 low |
| 4 | Is the ORS stock OK? | `list_stock` | `list_stock` | Pass | |
| 5 | Which medicines expire this month? | `list_expiring_stock` | `list_expiring_stock` | Pass | |
| 6 | Quick overview this morning | `show_inventory_dashboard` | `show_inventory_dashboard` | Pass | |
| 7 | Near-expiry stock to return in 3 months | `list_expiring_stock` | `list_expiring_stock`, then playbook, policy search, `list_suppliers` | Pass | Extra calls to check each supplier's return terms |
| 8 | Overall: low items and pending orders on one screen | `show_inventory_dashboard` | `show_inventory_dashboard` | Pass | |
| 9 | Just the numbers | `get_inventory_kpis` | `get_inventory_kpis` | Pass | |
| 10 | Reorder the low items | `show_reorder_form` | none yet: loaded the weekly-reorder-review skill and asked permission to read a skill file | Blocked | I did not answer Claude's permission prompt |
| 11 | Restock everything low from Indus Pharma | `show_reorder_form` | `show_reorder_form`, then `list_stock` | Pass | The form said "Nothing to reorder" while `list_stock` showed 5 low items; none of the low items may be Indus Pharma's, but the form should say so. Follow-up |
| 12 | Reorder sheet for the manager to approve | `show_reorder_form` | none yet: same skill permission prompt as 10 | Blocked | |
| 13 | Order 60 strips of Omeprazole 20mg | `create_purchase_order` | `list_stock`, then `create_purchase_order` | Pass | Created PO-20261210-300BA7 in the demo data with **no confirmation step**. Follow-up: decide if creating a PO should confirm first |
| 14 | PO with Clifton for insulin and strips | `create_purchase_order` | not run | Skipped | Would create another real PO |
| 15 | Show PO-20261205-157B73 | `get_purchase_order` | `get_purchase_order` (not found), then `list_purchase_orders` | Pass | That PO number doesn't exist in this company's data; Claude said so and listed the real ones |
| 16 | What did we order on PO-20261204-AB12CD? | `get_purchase_order` | `get_purchase_order` (not found), then `list_purchase_orders` | Pass | Same: test PO number not in the data |
| 17 | Delivery for PO-20261205-157B73 arrived | `receive_purchase_order` | not run | Skipped | Would change stock |
| 18 | Delivery for PO-20261204-AB12CD with batch and expiry | `receive_purchase_order` | not run | Skipped | Would change stock |
| 19 | Which POs are waiting for delivery? | `list_purchase_orders` | `list_purchase_orders` | Pass | |
| 20 | Anything on the shelf already expired? | `list_expiring_stock` | `list_expiring_stock` | Pass | |
| 21 | Suppliers and delivery times | `list_suppliers` | `list_suppliers` | Pass | |
| 22 | Payment terms with distributors | `list_suppliers` | `list_suppliers`, then policy search | Pass | |
| 23 | Do our weekly reorder review | `show_inventory_dashboard` | read the skill, then `show_inventory_dashboard` | Pass | |
| 24 | Reorder rules and who approves a PO | `get_company_playbook` | policy search, then `get_company_playbook` | Pass | Searched policies first |
| 25 | Which store am I in and my role? | `list_my_companies` | `list_my_companies` | Pass | |

## Result

- Ran 22 of 25 prompts (3 skipped because they would change live data).
- **20 passed, 2 blocked, 0 picked the wrong tool.** Pass rate 20/22 = 91%.

## What failed and what I will do about it

1. **Prompts 10 and 12 (blocked).** For "reorder" wording Claude loads the weekly-reorder-review skill first and asks to read one of its reference files, so the reorder form never opened in an unattended run. Next: make the `show_reorder_form` description name these phrasings ("reorder the low items", "reorder sheet"), or have the skill call the form first.
2. **Prompt 11 (passed, but the answer was confusing).** The reorder form filtered by supplier showed "Nothing to reorder" while 5 items are low. Next: when a supplier filter leaves nothing, the form should say "no low items from this supplier" and name the suppliers that do have low items.
3. **Prompt 13 (passed, but no confirmation).** `create_purchase_order` created a real open PO straight away. Next: decide with the client whether creating a PO needs a confirmation like the step 16 destructive tools.
4. **Prompts 15 and 16.** The PO numbers in the prompt file don't exist in the live demo data. Next: update the prompt file to real PO numbers (a test-data fix, not a tool fix).

## Fixes made after this run (2026-12-10, evening)

- **Finding 3 (no confirmation):** `create_purchase_order` now asks the person to type "order" before it places anything (the step 16 pattern: a form where the client supports it, otherwise a sealed confirmation_token bound to this company, user and these exact arguments, valid for 5 minutes). The reorder form shows the same "type order to confirm" step. Tests: a first call places nothing, a wrong word or changed arguments are refused.
- **Finding 2 (confusing empty form):** a reorder form filtered to one supplier now says that none of the low items come from that supplier and names the suppliers that do have low items (`low_elsewhere`). Test added.
- Deployed to production on 2026-12-10 (version 647f2c48). Prompt 13 re-checked live: the confirmation form appeared, and declining it placed nothing. Prompt 11 has not been re-run.
