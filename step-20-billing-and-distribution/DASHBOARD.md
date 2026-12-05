# The intent-driven dashboard (step 19)

The user asks in plain language. The model picks the **tool**, the tool carries the **screen** (`_meta.ui.resourceUri`), and the
screen fills itself from the tool's result. Nothing is a menu or a route. The model decides what to show; the server decides what
is allowed (company from the verified token, read-only tools, fixed SQL).

## Ten example intents

| # | The user says | Tool | Screen (widget) | Skill involved |
| --- | --- | --- | --- | --- |
| 1 | "How are sales going this month?" | `show_sales_dashboard` (`period: this_month`) | sales-dashboard | |
| 2 | "Are we up on last month?" | `get_sales_kpis` | kpi-cards | |
| 3 | "Which products sell best? Chart it." | `get_sales_summary` (`group_by: product`) | sales-chart | |
| 4 | "Revenue by month this year" | `get_sales_summary` (`group_by: month`) | sales-chart | |
| 5 | "Show me Acme's orders" | `list_orders` (`customer`) | orders-table | |
| 6 | "I need to enter an order" | `show_order_form` | order-form | |
| 7 | "Do a monthly review for November" | `show_sales_dashboard`, then `get_sales_summary`, `list_orders` | sales-dashboard, sales-chart, orders-table | `monthly-sales-review` |
| 8 | "Start the quarterly report" | `generate_sales_report` | task-status | |
| 9 | "What is our returns policy?" | `search_sales_policy` | none (text with citations) | |
| 10 | "Who are our top customers, and how are they trending?" | `show_sales_dashboard` (`focus: customers`) | sales-dashboard | |

If an intent needs a screen that does not exist, the answer is text, never a broken widget.

## The widget library (`widgets/shared/components.tsx`)

| Part | Used by | Props |
| --- | --- | --- |
| `KpiCard`, `KpiGrid` | kpi-cards, sales-dashboard | `label`, `value` (already formatted), `changePct` |
| `BarChart` | sales-chart, sales-dashboard | `items[{label,value,short,full,share?}]`, `variant` (`columns` or `rows`), `ariaLabel`, `caption` |
| `DataTable` | sales-dashboard | `columns[{key,header,numeric?,render}]`, `rows`, `rowKey`, `empty` |
| `Section` | sales-dashboard | `title`, `hint?` |
| `ErrorCard`, `LoadingCard` | every screen | `text` / `label`, `lines?` |

Rules: no tool names or data shapes inside the library; colours come only from the host's theme variables (`styles.css`); every chart has a
table twin for screen readers; a change is shown with an arrow and words, never colour alone.
Sortable and paged tables (orders-table) and the form (order-form) keep their own code because their behaviour is specific.

## How the model chooses between the tools (the descriptions are the prompt)

| Question type | Tool | The description says "not this one" for |
| --- | --- | --- |
| Headline numbers and change | `get_sales_kpis` | a full picture, a ranking, a month-by-month chart |
| Full picture on one screen | `show_sales_dashboard` | just the numbers, browsing orders, regrouping a chart |
| Ranking or trend to explore | `get_sales_summary` | individual orders |
| Individual orders | `list_orders` | totals and rankings |

## Where generative UI works, and where a fixed UI is better (fill in after the evaluation, in NOTES.md)

Prompts to think about: a person who asks the same ten questions every Monday; a screen with twenty filters; a screen that must look exactly
the same every time for an audit; a client that cannot render widgets.

## Evaluation

`npm run evals:dashboard` runs `evals/dashboard-prompts.json` (20 prompts) against your deployed staging server: the right tool, the right
arguments, and the right screen (read from `tools/list`). Then run the same prompts by hand in Claude and ChatGPT and record what actually opened.
