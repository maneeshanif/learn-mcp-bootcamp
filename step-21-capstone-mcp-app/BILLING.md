# Plans, usage and Stripe (step 20, TEST MODE only)

Nothing in this step moves real money. The code refuses any Stripe key that does not start with `sk_test_`.

## The three plans

| | Free | Pro | Business |
| --- | --- | --- | --- |
| Usage units per month (per company) | 100 | 5,000 | 50,000 |
| Reports and imports (background work) | no | yes | yes |
| Price shown to people | $0 | $29 / month | $199 / month |
| Where the real price lives | none | Stripe test price `STRIPE_PRICE_PRO` | Stripe test price `STRIPE_PRICE_BUSINESS` |

One **unit** = one ordinary tool call. A report costs `10 + the days it covers` (a year is 375). `get_my_plan`, `upgrade_plan` and
`list_my_companies` cost nothing and always work, so a company at its limit can still see why and upgrade. The limits live in `src/plans.ts`;
change them there and in this table together.

## Do the limits cover our costs? (fill in with current prices in phase 2)

The method, not the numbers, is what to keep. For one company on each plan at its full limit:

```
monthly cost per unit  =  (Workers requests + Neon compute/storage share + Durable Object requests + Workers AI for search
                           + Queue / Workflow steps for background work)  /  units
plan must satisfy:     price  >=  limit x cost per unit x safety factor (2 or more)
```

Assumptions to check against the Cloudflare and Neon pricing pages when you deploy (write the real figures in `NOTES.md`):

1. A typical call is one Worker request, one Hyperdrive/Neon transaction of a few queries, one Durable Object call (the meter) and one KV read.
2. A report reads about 500 orders per page, one Workflow step per page, so a year is a few dozen steps plus one Neon read each.
3. Neon is the largest cost and is shared: price a company by how many compute-seconds its calls use, not by its row count.
4. The Free plan has no background work because that is where the cost is highest and a free tenant is least likely to pay.

## Where each check happens

| Check | Where | Source of truth |
| --- | --- | --- |
| Is this person an admin who may upgrade? | `upgrade_plan` and `GET /billing/upgrade` | the verified token / sign-in session and the D1 membership row |
| Which plan does this company have right now? | start of every tool call (`instrument.ts` gate, `billing.ts`) | `billing_accounts` in Neon, cached in KV for 60 seconds (dropped by the webhook) |
| How many units are used this month? | `CompanyMeter` Durable Object named `org:<orgId>` | the object (one at a time, so 20 simultaneous calls cannot pass the limit) |
| Did the company pay? | `POST /stripe/webhook` | Stripe's signed event, never the chat, never a redirect URL |
| May this background job still run? | before each report page, before publishing, before each import batch | the database, re-read every time (never the cache, never the plan at start) |

If the meter itself is unavailable the call is allowed and an error is logged: the limit is a guard rail, and the invoice comes from Stripe.

## Paying happens outside the chat

1. `upgrade_plan` (admins only) creates a Checkout session on the server and records `session id -> company` in `billing_checkouts`.
2. A client that can show a link (URL-mode elicitation) opens the Stripe page; any other client gets the URL as text. The same page is reachable at `/billing/upgrade?plan=pro` for a signed-in admin.
3. The person pays on Stripe's page. No tool and no widget ever sees or asks for card details.
4. Stripe calls `/stripe/webhook`. The signature is checked first (5 minute window, constant-time compare). The company comes from `billing_company_for_session(session id)`, one narrow SQL function that returns only a company id, and only then does `forTenant` set the tenant and the plan change.
5. Each event id is stored once (`billing_events`), and an event older than the last one applied is ignored (`last_event_at`).
6. `get_my_plan` shows the new plan. The widget shows usage and plan only.

## What can go wrong, and what stops it

| Attack or accident | Stopped by |
| --- | --- |
| A member upgrades the company | role check before any session is created (test: "who may upgrade") |
| A forged or replayed webhook | signature and 5 minute window (tests: "the webhook signature", "the webhook route") |
| Metadata in the webhook names another company | the company is read only from our own recorded session / subscription (test: "metadata naming another company") |
| Stripe delivers an event twice | `billing_events` primary key (test: "the same event twice") |
| Events arrive out of order | `last_event_at` (test: "older event") |
| Many calls at once pass the limit | the Durable Object counts them one at a time (test: "twenty at once") |
| A company cancels while a report or import is queued | run-time plan check in the Workflow and the import consumer (import tested; the Workflow check is exercised in phase 2) |
| Someone uses a live key | `assertTestKey` refuses any key that is not `sk_test_` |
