# Step 05 notes

**Live MCP URL:** https://learn-mcp-step-05.manees7865.workers.dev/mcp

Step 4's server (Better Auth sign-in, companies and roles), now backed by **Neon Postgres** for the business data. The KV notes tools are gone; three read-only tools answer questions about a company's sales: `describe_schema`, `answer_business_question` and `compare_designs`. Sign-in data stays in D1, and `list_company_members` is kept from step 4.

## What I built

| File | What it does |
| --- | --- |
| `db/migrations/0001_staging_flat_sales.sql` | The messy spreadsheet, loaded into `staging.flat_sales` (285 rows, everything is text), with the five problems put in on purpose. |
| `db/migrations/0002_first_normal_form.sql` | 1NF: splits the multi-value cells into `staging.sales_1nf`. |
| `db/migrations/0003_second_normal_form.sql` | 2NF: `staging.products_2nf`, `staging.orders_2nf`, `staging.order_lines_2nf`. |
| `db/migrations/0004_third_normal_form.sql` | 3NF: the real tables `categories`, `products`, `customers`, `orders`, `order_items`, each row owned by an `org_id`, and the demo company's data. |
| `db/seed/copy-demo-company.sql` | Copies the demo company (`org_demo`) into any company. |
| `scripts/migrate-lib.ts`, `scripts/migrate.ts` | The migration runner (below). `npm run db:migrate [-- deploy\|test]`. |
| `scripts/seed-company.ts` | `npm run db:seed -- <orgId> [deploy]`: gives a signed-in company its sales data. |
| `src/db.ts` | `withDb`: one `pg` connection per call, with an `error` listener, always closed. |
| `src/questions.ts` | The ten questions as fixed SQL, the flat-sheet versions of five of them, and the anomaly queries. |
| `src/tools.ts` | The three read-only tools (plus `list_company_members`). |
| `test/` | 30 tests in the Workers runtime against a real Neon branch. |

Own resources for this step: Worker `learn-mcp-step-05`, D1 database `learn-mcp-step-05-auth`, and Neon project `stockroom-mcp` with branches **`step-05`** (the live data), **`step-05-dev`** (a copy to experiment on) and **`step-05-test`** (wiped and rebuilt by every test run). `BETTER_AUTH_SECRET` and `DATABASE_URL` are Wrangler secrets; `.dev.vars` holds the local values and is git-ignored. The step 4 KV namespace is not used any more, so this step has no KV binding.

## Why `pg`, and why my own small migration runner

Neon recommends node-postgres (`pg`) from a Worker, together with Hyperdrive, which step 6 adds. `pg` runs on Workers because `nodejs_compat` is on by default for today's compatibility date, and the `pg-cloudflare` shim turns its TCP socket into a Workers socket. I opened one connection per tool call and closed it again, because a Worker must not keep state between requests and a connection is state. The `error` listener on every `Client` turns a dropped connection into a log line: without it, `pg` emits an unhandled `error` event and the request crashes.

The migration runner is about 50 lines (`scripts/migrate-lib.ts`). It reads `db/migrations/*.sql` in name order, runs each file inside its own transaction (Postgres can roll back DDL), and writes the file name into a `schema_migrations` table, so running it twice applies only the new files. I did not pull in a migration tool because I can read every line of this one, and a failed file rolls back cleanly.

## Tables, rows, keys

A **table** is one kind of thing (customers), a **row** is one customer, and a **primary key** identifies the row. Here every key starts with `org_id`, the company, and a **foreign key** is a column (or columns) that point at a row of another table. For example `orders (org_id, customer_id)` points at `customers (org_id, customer_id)`. Because the company is inside every foreign key, an order of company A can never point at a customer of company B; Postgres refuses it (there is a test for that).

## The walkthrough: 1NF, 2NF, 3NF

### The flat spreadsheet and its anomalies (`staging.flat_sales`)

One row per order line, repeating the customer's name, email and city and the product's name, category and price. I put in five problems that real sheets have. These are the queries that show them (run on the `step-05-dev` branch):

- **Update anomaly.** Karachi Foods moved, but the city was only changed on some rows:
  `SELECT customer_city, count(*) FROM staging.flat_sales WHERE customer_name = 'Karachi Foods' GROUP BY 1;` gives Karachi 13 and Lahore 9. Which city is right? The sheet cannot say, because the same fact is written 22 times.
- **Insert anomaly.** `order_ref`, `order_date`, the customer columns and `quantity` are `NOT NULL`, so I cannot record a new product (or a new customer) until it is on an order. "Green Tea 100 bags" has never sold, so it has no place in the sheet.
- **Delete anomaly.** `SELECT order_ref, customer_name, product_name FROM staging.flat_sales WHERE customer_name = 'Zubair Stores' OR product_name = 'Saffron 5g';` returns one row. Delete that one order and the customer's email and city and the product's price are gone.
- Also in the sheet: the same product in two category spellings ("Beverage" and "Beverages"), one product at two prices (the September price rise), and three rows with several products in one cell.

### 1NF: one value per cell

**Rule:** each cell holds one value, no repeating groups. **Breaks it:** `product_name`, `category`, `unit_price` and `quantity` in the three rows SO-9001 to SO-9003, such as `'Basmati Rice 5kg; Sunflower Oil 1L'` and `'1450; 620'`. **Migration `0002`:** `unnest()` walks the four split arrays side by side, so each product gets its own row in `staging.sales_1nf`, and the columns get real types (`numeric`, `integer`). 285 rows become 289. The key is now `(order_ref, product_name)`.

### 2NF: every fact depends on the whole key

**Rule:** in a table with a composite key, every other column depends on the whole key. **Breaks it:** in `sales_1nf` (key: `order_ref` + `product_name`), `order_date` and the `customer_*` columns depend on `order_ref` alone, and `category` and the price depend on `product_name` alone. **Migration `0003`:** three tables, each fact stored by the part of the key it depends on: `products_2nf` (12 products), `orders_2nf` (144 orders) and `order_lines_2nf` (289 lines). While splitting I made two data decisions: "Beverage" becomes "Beverages", and a product's list price is the most recent price it sold at.

### 3NF: no column depends on another non-key column

**Rule:** no column depends on another non-key column. **Breaks it:** in `orders_2nf` the key is `order_ref`, yet `customer_name` and `customer_city` depend on `customer_email`, which is not the key. A customer's details are repeated on every order. **Migration `0004`:** `customers` gets its own table (a customer's city is the one on their most recent order, so Karachi Foods is in Lahore now), and `categories` gets one too. The result is `customers`, `categories`, `products`, `orders` and `order_items`, each row with an `org_id`, the company in every key, and `NOT NULL`, `CHECK` and `UNIQUE` constraints. The same migration loads the cleaned data into the demo company (`org_demo`), and adds the product and customer that the flat sheet could not hold, which are the insert anomaly solved: "Green Tea 100 bags" has no orders, and "Noor Bakers" has no orders either.

Counts in the live `step-05` branch for a seeded company: 16 customers, 13 products, 5 categories, 144 orders, 289 order lines.

### The copy kept on purpose

`order_items.unit_price` is the price the customer actually paid, and it breaks 3NF on purpose, because it could be looked up from `products.price`. If I raised the catalog price of Basmati Rice from 1450 to 1520 and looked the price up, last quarter's revenue would change. The question `price_changes` shows it: Basmati Rice sold at 1450 on old lines while today's catalog price is 1520.

### ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "has"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "contains"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        bigint category_id PK
        text name "UNIQUE per org"
    }
    products {
        text org_id PK
        bigint product_id PK
        bigint category_id FK
        text name "UNIQUE per org"
        numeric price "today's catalog price"
    }
    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "UNIQUE per org"
        text city
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_ref "UNIQUE per org"
        bigint customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        bigint order_id PK
        int line_no PK
        bigint product_id FK
        int quantity
        numeric unit_price "copy on purpose"
    }
```

Every foreign key includes `org_id`, so a row can only point at a row of its own company.

## The tools

- **`describe_schema`** reads `information_schema` and `pg_constraint` and returns the tables, columns and constraints (optional `schema`: `public` or `staging`).
- **`answer_business_question`** takes a question name from a fixed list of ten (`monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `orders_per_month`, `average_order_value`, `products_never_sold`, `customers_without_orders`, `price_changes`) and an optional `limit`. Each is one reviewed, parameterized query; `$1` is the signed-in user's company, taken from the verified token, never from tool input.
- **`compare_designs`** asks the same question of `staging.flat_sales` and the normalized tables and reports the differences and the anomalies. The flat sheet is shared sample data (it has no `org_id`); the normalized side is the caller's company.
- All three have `readOnlyHint: true` and an `outputSchema`. The model can never run SQL of its own: `question` is an enum, so anything else is rejected before a query runs (there is a test with `monthly_revenue; DROP TABLE orders`).

## Security review

- **Secrets.** The Neon connection string is a Wrangler secret on the Worker and a line in `.dev.vars` locally. `.dev.vars.example` has placeholders only. Nothing with a password is in git. `withDb` never logs it.
- **SQL injection.** Every value goes in as a parameter (`$1`, `$2`). The only text that reaches SQL is a fixed query chosen by an enum key.
- **Tenancy.** Every query filters by `org_id = $1`, and every key and foreign key contains `org_id`. A test seeds two companies and checks that one company never sees the other's rows through any tool. Postgres row-level security is step 6; this step enforces the company in the query and in the keys.
- **Known limits.** A new connection per tool call (about half a second to Singapore; Hyperdrive in step 6 pools it). The Neon user is the project owner, so it can write; step 6 adds a restricted role. `compare_designs` reads one shared sample sheet.

## Tested

- `npm run typecheck` is clean and `npm test` passes: 30 tests in the Workers runtime against a **real Postgres** (the `step-05-test` branch, wiped and rebuilt from `db/migrations/` by `test/global-setup.ts` before every run, so the migrations are tested on a fresh database each time). The 17 sign-in, token and company tests from step 4 still pass (the notes-isolation tests became one test that two companies never see each other's sales), and 13 new ones check the schema (company in every key, composite foreign key refusal, CHECK and UNIQUE), all ten questions, that monthly revenue adds up to the total, the limit, the price kept at sale time, the never-sold product and customer without orders, the enum refusing SQL, read-only annotations, cross-company isolation, and `compare_designs` (the two-city customer, the multi-value rows, the category spellings).
- The migrations also ran cleanly on a fresh Neon branch (`step-05`, the live one) with `npm run db:migrate -- deploy`.
- Live: `/mcp` returns 401 with the discovery header and the discovery documents answer.

## Prompts to try in Claude and ChatGPT

1. "Explain the schema of my sales database and how it is normalized." (`describe_schema`)
2. "Which three products earn the most revenue?" (`answer_business_question`, `top_products`)
3. "How did revenue change month by month?" (`monthly_revenue`)
4. "Who are my best customers and in which cities?" (`best_customers`)
5. "Why did the old spreadsheet show Karachi Foods in two cities?" (`compare_designs`)

## Client behavior

- **Claude (claude.ai):** custom connector `Step 5`. I asked it to explain the schema, name the three top products and ask the comparison tool why the old spreadsheet showed Karachi Foods in two cities. It called the tools, listed the five tables with their keys, explained the staging steps, gave Basmati Rice 5kg (Rs 118,500), Tea Leaves 900g (Rs 93,500) and Wheat Flour 10kg (Rs 92,500), and named the update, category-spelling and price anomalies. Screenshots: `claude.png` (schema) and `claude-revenue.png` (revenue and the comparison). Its reading of the city table was a little loose: Karachi Foods moved to Lahore in the normalized data, so Karachi has no revenue there, and Claude said so only as "fits with".
- **ChatGPT:** custom MCP server `Step 5` (OAuth, a Client ID Metadata Document again). It answered with the same schema, the same top three and its own diagram. Screenshots: `chatgpt.png` and `chatgpt-revenue.png`.
- **Same numbers in both clients**, because both read the same fixed queries. Both clients needed the connector to be added and signed in before they could see the tools; before that each one said the Step 5 connector was not available instead of guessing.
- The test account is `step5.tester@example.com`, signed in by the person who owns the account; the screenshots show nothing private.

## Submission checklist

- [x] Fork synced with the bootcamp repo (upstream/main merged before starting)
- [x] All code in `step-05-relational-databases/` and pushed; no secrets committed (`.dev.vars.example` only, and no Neon connection string)
- [x] Deployed to my Cloudflare account and the `/mcp` URL works
- [x] The migrations run cleanly on a fresh Neon branch
- [x] NOTES.md has the 1NF, 2NF and 3NF walkthrough and the ER diagram
- [x] Works in claude.ai
- [x] Works in ChatGPT (custom MCP server)
- [x] `claude.png` and `chatgpt.png` committed, showing the schema being explained and a business question answered (plus `claude-revenue.png` and `chatgpt-revenue.png`)
- [x] NOTES.md starts with the live `/mcp` URL
- [x] Reflection below
- [x] Tagged `step-05-done`
- [ ] Submitted through the form

## Reflection

- **What I learned:** a table is easiest to design by asking "which key does this fact depend on?", and putting the company inside every key and foreign key means Postgres itself refuses a row that points at another company's data.
- **What was hard and how I got past it:** the model-facing tools had to be both safe and useful. I solved it by giving the model a list of named questions instead of SQL, and by testing against a real Neon branch, because a mock would not have caught a wrong query. The flat-versus-normalized comparison also taught me that two designs can both look right until you ask who a customer's city belongs to.
- **What I will learn next on my own:** how Hyperdrive and Postgres row-level security protect these queries (step 6), and how to read a query plan to see why one query is slower than another.

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-05`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-05-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.
