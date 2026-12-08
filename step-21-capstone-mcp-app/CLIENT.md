# CLIENT.md: Stockroom Inventory for a neighbourhood medical store

> ⚠️ **ROLE-PLAY, NOT A REAL CLIENT.** The step 21 README allows "a real small business, or a classmate playing one". This file is set up for a **classmate, relative or friend playing the owner of a neighbourhood medical store (pharmacy) in Karachi**. Nothing below is a real interview, a real quote or a real result yet.
>
> Every line marked **[FILL IN]** must be written by me (the learner) from the actual conversation. The questions, scope, price and tests were drafted by Claude before the talk as a starting point. Change any of them that the talk proves wrong. Never present this as feedback from a real store. If a real store owner agrees to talk, replace "role-play" with their store and say so here.

| | |
| --- | --- |
| Client (role-play) | "[FILL IN: store name]" medical store, [FILL IN: area], Karachi |
| Played by | [FILL IN: first name], playing the owner. Real shop experience: [FILL IN: none / works in a shop / family runs one] |
| Date of discovery talk | [FILL IN] |
| Date of demo | [FILL IN] |
| Live server used in the demo | https://learn-mcp-step-21.manees7865.workers.dev/mcp |
| Demo data | The sample medical store from `npm run db:seed:pharmacy` (fictional distributors, generic medicine names, made-up costs). No real store data is used. |

## Why this niche

| Option | Fit with what the app does | Verdict |
| --- | --- | --- |
| **Neighbourhood medical store** | Hundreds of items, four to ten distributors, orders on fixed days, deliveries to check, and **expiry dates** that cost real money when missed. Every core tool and the new expiry check are used. | **Chosen** |
| Kiryana (general store) | Same reorder and delivery flow, fewer expiry worries, lower margins and less willingness to pay. | **Backup.** The app works unchanged; skip the expiry demo step. |
| Mobile accessories shop, bakery | Weak fit: no distributor orders on fixed days (accessories) or stock that is made, not bought (bakery). | Not chosen |

Which real business I would sell it to next, and what I would ask them first: **[FILL IN]**

## 1. Discovery notes (30-minute talk)

Brief for the person playing the owner (give it to them before the talk): *You own a medical store with two counter staff, open 10 am to midnight. About 800 products, from tablets to baby formula. Four to six distributors' salesmen visit weekly or take orders on WhatsApp; most give credit and some take back near-expiry stock if you return it early enough. You track stock in a register, a "shortage" notebook at the counter and your memory. Last month you ran out of a common syrup twice and lost customers, and at the yearly check you threw away expired stock worth several thousand rupees that the distributor would have taken back if you had noticed earlier. You have little time and are wary of anything that costs money every month.*

Questions to ask, with space for their answers in their own words (write Roman Urdu if they spoke it):

1. How do you know today what is running low? Who writes the shortage list? **[FILL IN]**
2. Who decides what to order, and on which days do the distributors come? **[FILL IN]**
3. How do you place an order now (salesman visit, phone, WhatsApp)? **[FILL IN]**
4. What happened the last time you ran out of something? What did it cost? **[FILL IN]**
5. How do you check a delivery against what you ordered? Do you look at batch numbers and expiry dates? **[FILL IN]**
6. How do you find stock that is close to expiry today? How much did you throw away or return last year? **[FILL IN]**
7. What are your distributors' rules for taking back near-expiry stock? **[FILL IN]**
8. Which items need special care (fridge items such as insulin, prescription-only, controlled medicines)? **[FILL IN]**
9. Do you and your staff use a phone or computer at the counter? Which apps, which language? **[FILL IN]**
10. Who may see your stock and buying prices, and who must not? Who may place an order? **[FILL IN]**
11. What would make this worth paying for every month? How much feels fair? **[FILL IN]**
12. What would make you stop using it after a week? **[FILL IN]**

Summary of what I learned (three to five lines, my own words): **[FILL IN]**

## 2. One-page proposal

**Problem (to confirm in the talk):** the store finds out an item is out when a customer asks for it, ordering depends on the owner's memory, and expired stock is found too late to return to the distributor.

**What I will deliver (scope):**
- Sign-in for the owner (manager) and helpers (staff), with the store's data visible only to that store.
- Ask in Claude or ChatGPT, in plain words: "what is low", "morning check", "what expires this month", "reorder the low items", "the delivery came".
- Four screens in the chat: stock table, inventory dashboard, reorder form, purchase-order card. The expiry list is in the chat text.
- Batch numbers and expiry dates recorded when a delivery is received; deliveries that are already expired are refused.
- A weekly review that lists what to order and what is expiring, following the store's own rules and approver (written once in the playbook).
- Purchase orders placed only by the owner; any helper can mark a delivery received.
- Setup of the store's distributors and starting stock, and one hour of training for the staff.

**Out of scope (for this version):**
- Counter sales reducing stock automatically (no link to a billing or POS system yet), so stock and batches change only when deliveries are received.
- Prescriptions, the controlled-drugs register and any other regulatory record. The store keeps those as today.
- Any medical advice or medicine substitution. The app answers stock questions only.
- Sending the order to the distributor by WhatsApp or email (the owner sends it as today).
- Real online payment (billing is in Stripe test mode in this bootcamp).

**Timeline:** setup in one week, then a two-week trial. [FILL IN or change after the talk]

## 3. Price and the costs behind it

Draft (see NOTES.md "Price"): **$29 a month (about Rs 8,000)** per store on the Pro plan (`src/plans.ts`), after a free two-week trial. This may be high for a Karachi store; ask what feels fair, and lower the plan price in `src/plans.ts` if the talk says so. The argument to test: one near-expiry carton returned to the distributor in time can be worth more than the monthly price.

| Cost (per month) | Amount | Shared by |
| --- | --- | --- |
| Cloudflare Workers Paid plan | $5 | every store on the account |
| Neon database | free plan for a pilot; paid plan later | every store |
| Durable Objects, KV, D1 calls | cents per store | each store |
| My support time (setup and questions) | [FILL IN: hours x my rate] | this store |

Check current prices on [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [Neon pricing](https://neon.com/pricing) before quoting.

What the owner said about the price: **[FILL IN, their words]**
Price we agreed (or why we did not): **[FILL IN]**

## 4. Business value (fill in from the talk)

| Problem today | Cost to the store (their estimate) | What the app changes |
| --- | --- | --- |
| Running out of common items | [FILL IN: customers lost per month] | "What is low" and the weekly review before each distributor's day |
| Expired stock found too late | [FILL IN: rupees thrown away per year] | `list_expiring_stock` in the weekly review, early enough to return |
| Orders from memory | [FILL IN: time per week] | Reorder form with suggested quantities per distributor |

## 5. Live demo notes

Follow the three-minute script in NOTES.md, on the live server with the sample store loaded, with the owner (role-play) giving the prompts in their own words.

| Step | What they asked (their words) | Screen or answer that appeared | Their reaction |
| --- | --- | --- | --- |
| Morning check | [FILL IN] | [FILL IN] | [FILL IN] |
| What is low | [FILL IN] | [FILL IN] | [FILL IN] |
| What is expiring | [FILL IN] | [FILL IN] | [FILL IN] |
| Reorder | [FILL IN] | [FILL IN] | [FILL IN] |
| Delivery received, with batch and expiry | [FILL IN] | [FILL IN] | [FILL IN] |

What they liked: **[FILL IN]**
What confused them or what they asked for next: **[FILL IN]**
What I will change because of it: **[FILL IN]**

## 6. Acceptance tests (in the client's words)

Draft wording to agree with the owner before the demo; rewrite each in their own words (Roman Urdu is fine). Mark each one **passed** or **failed** only after they try it themselves.

| # | Acceptance test | Client: Claude or ChatGPT | Result | Note |
| --- | --- | --- | --- | --- |
| 1 | "When I ask what is short, I see only the medicines I need to order and how many I have left." | [FILL IN] | [ ] passed / [ ] failed | [FILL IN] |
| 2 | "Every week it tells me which medicines expire in the next two months, and which are already expired, so I can return them to the distributor in time." | [FILL IN] | [ ] passed / [ ] failed | [FILL IN] |
| 3 | "I can prepare the order for one distributor in under two minutes and change the quantities before I place it." | [FILL IN] | [ ] passed / [ ] failed | [FILL IN] |
| 4 | "When the delivery comes, my helper enters the batch and expiry, the stock goes up once, and it refuses a carton that has already expired." | [FILL IN] | [ ] passed / [ ] failed | [FILL IN] |
| 5 | "My helper can check stock and receive deliveries but cannot place an order, and no other store can see my stock or my buying prices." | [FILL IN] (show with a second test company) | [ ] passed / [ ] failed | [FILL IN] |

Overall: **[FILL IN: accepted / accepted with changes / not accepted, and why]**

## 7. Adoption plan (five lines, after the demo)

1. Week 1: [FILL IN, for example load the distributors and the 100 fastest-moving items]
2. Week 1: [FILL IN, for example train the helpers on "what is low" and receiving]
3. Week 2: [FILL IN]
4. Week 3: [FILL IN]
5. How we decide whether to continue after the trial: [FILL IN]
