# Stockroom Inventory: design draft (Phase 1, generic code)

This is a starting design written with the generic code. It is NOT the finished design: in the step 21 session you interview the
"client", decide the extras and write your own NOTES.md. Nothing here is signed off.

## Core (built generically)
- Sign-in and companies: Better Auth + D1, organization plugin (carried over from step 20). `member` = staff, `admin` = manager.
- Data: `db/migrations/0017_inventory.sql` adds suppliers, stock_levels, purchase_orders, purchase_order_lines on the existing `products`
  catalog, all with forced row-level security. Needs its own Neon project or branch (Phase 2).
- Tools (`src/inventory-tools.ts`): list_stock, list_suppliers, list_purchase_orders, get_inventory_kpis, create_purchase_order (manager),
  receive_purchase_order.
- Security, tests, logs, environments and CI/CD are inherited from steps 16 to 18.

## Carried over from step 20 and still to be justified or removed
Everything else in this folder (sales tools, search, drafts, imports, reports, tasks, events, billing) is step 20's code. The capstone rule is
"only the extras the client needs": in the session, decide which of these stay, and delete the rest together with their tests and docs.

## Still to do in the step 21 session
- Remove or keep the sales-specific code (step 3 of the README prompts).
- Widgets for the stock table, reorder form, purchase-order card and KPI dashboard (step 5).
- Inventory seed data for two sample companies, cross-tenant tests against a real Neon branch.
- Choose at least two extras with need, why-simpler-is-not-enough and running cost; update NOTES.md.
- SECURITY.md update, 25-prompt evaluation, CLIENT.md.

## Update (second pass, 2026-12-06)
Done since: the four screens, the weekly-reorder-review skill, the 25-prompt eval set, the SECURITY.md rows for the new write tools,
`test/inventory.test.ts`, and a role-play `CLIENT.md` to fill in. The chosen extras and the ones left out are in NOTES.md. Still open: removing
or keeping the sales code, inventory seed data for a second sample company on the live server, and the real tests and deploy.

## Update (niche pass, 2026-12-08): the pharmacy client
The client is a neighbourhood medical store (CLIENT.md, still a role-play). Its biggest stock problem after running out is medicine expiring on
the shelf, so this pass adds `db/migrations/0018_batches_expiry.sql` (`stock_batches`: batch number, expiry date, quantity, the delivery it
came on; forced row-level security), the read-only tool `list_expiring_stock`, optional batch numbers and expiry dates on
`receive_purchase_order` (expired deliveries refused), an expiry step in the weekly-reorder-review skill, and a sample medical store
(`npm run db:seed:pharmacy -- <orgId>`). Design choice: `stock_levels.on_hand` stays the count the app reorders from, and batches record when
part of that stock expires. Selling at the counter does not reduce batches yet (no POS link), so a batch's quantity is what was received.
