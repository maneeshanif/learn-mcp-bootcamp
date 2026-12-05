# Manual cross-client test plan (step 18)

Automated tests cannot see how a real client chooses tools or renders a widget. Run this against **staging** before every release,
in each of the three clients, using a TEST person in a TEST company (never a real customer). Mark each cell `pass`, `fail` or `n/a`,
write what you saw in Notes, and attach a screenshot for every `fail`.

Clients: **C** = claude.ai (web), **D** = Claude Desktop, **G** = ChatGPT (Plugins, custom MCP server).
Order of work: connect, then run every row in all three clients, then the isolation checks, then record results.

## 0. Connect and sign in

| Check | C | D | G | Notes |
| --- | --- | --- | --- | --- |
| Add the staging `/mcp` URL as a custom connector. The sign-in page opens. | | | | |
| Sign in, pick a company, approve. The tool list loads. | | | | |
| A person with two companies is asked which one to use. | | | | |
| Disconnect and reconnect: no stale company. | | | | |

## 1. Tools (one prompt each; the expected tool is in brackets)

Write the prompt in your own words. If the client picks a different tool, that is a finding about the tool's name or description, not a client bug.

| Area | Prompt idea | Expected | C | D | G |
| --- | --- | --- | --- | --- | --- |
| Companies | Which companies am I in? | list_my_companies | | | |
| Companies | Show my company settings. | get_company_settings | | | |
| Companies | (admin) Change the currency, then change it back. | update_company_settings | | | |
| Members | Who is in my company? | list_company_members | | | |
| Members | (admin) Invite a test address. | invite_member | | | |
| Members | (admin) Remove the test member. Confirmation appears; wrong word is refused. | remove_member | | | |
| Schema | What data do we keep? | describe_schema | | | |
| Orders | Show the latest 10 orders. | list_orders | | | |
| Orders | Total sales by month this year. | get_sales_summary | | | |
| Orders | Answer a free-form sales question. | answer_business_question | | | |
| Orders | Record an order for a known customer and product. | create_order | | | |
| Draft | Add two items to a draft, view it, submit it. | add_to_draft, view_draft, submit_draft | | | |
| Draft | Clear the draft. Confirmation appears. | clear_draft | | | |
| Search | What is our returns policy? (must cite, or say it does not know) | search_sales_policy | | | |
| Search | Find products like "waterproof boots". | find_products | | | |
| Policy | (admin) Add a short policy document. | add_policy_document | | | |
| Skills | Run the monthly sales review skill. | skill resource | | | |
| Playbook | Read, then (admin) update the company playbook. | get_company_playbook, update_company_playbook | | | |
| Imports | Import a 5-row CSV, then ask for its status. | bulk_import_orders, get_import_status | | | |
| Reports | Start a sales report; check status; (admin) approve it. | start_sales_report, get_report_status, approve_report | | | |
| Tasks | Generate a sales report as a task; poll it; fetch the result; cancel another one. | generate_sales_report, get_task, get_task_result, update_task, cancel_task | | | |
| Events | List recent events; set a threshold; subscribe, list and unsubscribe. | list_recent_events, set_sales_threshold, subscribe_to_events, list_event_subscriptions, unsubscribe_from_events | | | |
| Audit | (admin) Show the audit log. A non-admin is refused. | list_audit_log | | | |

## 2. Widgets (MCP Apps)

| Widget | What to check | C | D | G |
| --- | --- | --- | --- | --- |
| Orders table | Renders inside the chat; sorts; Load more works; light and dark theme both readable. | | | |
| Sales chart | Renders; switching month, product, customer works. | | | |
| Order form | Opens from the prompt; submits; the new order shows up in the table. | | | |
| Task status | Shows progress, the question a task asks, and the finished report. | | | |
| Fallback | Where a client does not render widgets, the text answer is still complete and useful. | | | |

## 3. Behaviour that differs between clients

| Check | C | D | G | Notes |
| --- | --- | --- | --- | --- |
| Confirmation of a destructive tool: form (elicitation) where supported, otherwise the two-call token fallback. | | | | |
| Long text results are paged, not dumped. | | | | |
| A tool error reads clearly and says how to recover. | | | | |
| Reconnecting after a deploy does not need a new sign-in beyond token expiry. | | | | |
| Tasks: client support for the Tasks extension is still rolling out. Note what happened (tools used, or native). | | | | |

## 4. Tenant isolation (a leak here fails the release)

| Check | Result |
| --- | --- |
| Signed in as company A, ask for company B's orders by name. Nothing from B appears. | |
| A removed member's next call is refused. | |
| A demoted admin can no longer use admin tools on the next call. | |
| A report or import started by a since-removed user stops with a clear reason. | |
| Skills and playbook of company A are not listed for company B. | |

## 5. Record

Copy this table into `NOTES.md` with the date, the release version and the person who ran it. Open an issue for every `fail`.
