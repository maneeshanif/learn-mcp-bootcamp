# Changelog

One entry per release, newest first. See RELEASE.md.

## Unreleased

- Step 21 (niche pass, pharmacy): migration 0018 stock_batches (batch number, expiry date, forced RLS); list_expiring_stock; batches and expiry dates on receive_purchase_order, with expired deliveries refused; expiry step in weekly-reorder-review 1.1.0; sample medical store seed (`npm run db:seed:pharmacy`); test/pharmacy.test.ts; eval prompts renamed to the sample store and three expiry prompts; SECURITY.md rows 18 and 19; package-lock.json added (a fresh `npm install` failed without it).
- Step 21 (second pass): four inventory screens (stock table, reorder form, purchase-order card, inventory dashboard) chosen by intent; show_inventory_dashboard, show_reorder_form and get_purchase_order; rate limit on the purchase-order writes; weekly-reorder-review skill; evals/inventory-prompts.json; test/inventory.test.ts; SECURITY.md rows 13 to 17.

- Step 21: plans (Free, Pro, Business), per-company usage meter, Stripe TEST-mode Checkout and webhook, get_my_plan and upgrade_plan, plan check on every tool call and before background work, DISTRIBUTION.md.
- Step 18: dev, staging and production environments; release pipeline with an eval gate and a manual production approval.
