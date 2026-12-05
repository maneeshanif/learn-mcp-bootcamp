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
