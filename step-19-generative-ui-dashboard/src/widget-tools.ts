import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import { FORM_CUSTOMERS_SQL, FORM_PRODUCTS_SQL } from "./queries";
import type { Tenant } from "./tenant";
import { WIDGETS } from "./widgets";

type Helpers = {
  toolError: (text: string) => { isError: true; content: { type: "text"; text: string }[] };
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | { isError: true; content: { type: "text"; text: string }[] }>;
};

/** How many customers and products the form's pick lists hold. A real client with thousands would switch to a search box. */
const FORM_LIST_LIMIT = 200;

/**
 * The two tools behind the order form screen (step 9):
 *  - show_order_form: the tool the MODEL calls to put the form on screen (optionally pre-filled);
 *  - list_order_form_options: a helper only the SCREEN calls, to fill its pick lists. `visibility: ["app"]` hides it
 *    from the model, so it never clutters the model's tool list. It is still a normal tool on this server, so it
 *    runs through the same sign-in and the same company check as every other tool.
 * Neither takes a company or user as input: the company comes from the verified token, through forTenant.
 */
export function registerWidgetTools(server: McpServer, tenant: TenantDatabase, identity: Tenant, { safely }: Helpers): void {
  registerAppTool(
    server,
    "show_order_form",
    {
      title: "Show the new-order form",
      description:
        "Open an interactive FORM where the user picks a customer, adds product lines and presses Record order. Use it " +
        "when the user wants to enter or place an order and has not given every detail (customer, products, quantities), " +
        "or asks for a form. You may pre-fill what the user already said: the customer's exact name and the product lines. " +
        "The form lists this company's own customers and products and, on submit, records the order itself (it calls " +
        "create_order). Nothing is saved until the user presses the button. If the user gave every detail and wants it " +
        "done now, call create_order directly instead.",
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(200).optional().describe("Exact customer name to pre-select, if the user named one."),
        items: z
          .array(
            z.object({
              product: z.string().trim().min(1).max(120).describe("Product name to pre-select."),
              quantity: z.number().int().min(1).max(10_000).describe("Units, a whole number from 1."),
            }),
          )
          .max(20)
          .optional()
          .describe("Order lines to pre-fill, if the user named products."),
        order_date: z.iso.date().optional().describe("YYYY-MM-DD to pre-fill the date, if the user gave one."),
      }),
      outputSchema: z.object({
        prefill: z.object({
          customer: z.string().optional(),
          items: z.array(z.object({ product: z.string(), quantity: z.number() })).optional(),
          order_date: z.string().optional(),
        }),
      }),
      // Showing a form changes nothing: the order is saved only when the user presses the button, by create_order.
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.orderForm.uri } },
    },
    async ({ customer, items, order_date }) => {
      const prefill = { ...(customer ? { customer } : {}), ...(items?.length ? { items } : {}), ...(order_date ? { order_date } : {}) };
      return {
        content: [
          {
            type: "text" as const,
            text:
              "The new-order form is open for the user." +
              (customer ? ` Customer pre-selected: ${customer}.` : "") +
              " Nothing has been saved yet: the order is recorded when the user presses Record order. Tell the user to fill in and submit the form.",
          },
        ],
        structuredContent: { prefill },
      };
    },
  );

  registerAppTool(
    server,
    "list_order_form_options",
    {
      title: "List the order form's customers and products",
      description:
        "Used by the order form screen to fill its pick lists: this company's customers (name and email) and products " +
        `(name and catalog price), up to ${FORM_LIST_LIMIT} of each. Not meant to be called directly; to look things up use list_orders or find_products.`,
      inputSchema: z.object({}),
      outputSchema: z.object({
        customers: z.array(z.object({ name: z.string(), email: z.string() })),
        products: z.array(z.object({ name: z.string(), price: z.number() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      // Only the screen calls this one: hidden from the model's tool list.
      _meta: { ui: { visibility: ["app"] } },
    },
    async () =>
      safely("load the form's customers and products", async () => {
        const { customers, products } = await forTenant(tenant, async (client) => ({
          customers: (await client.query<{ name: string; email: string }>(FORM_CUSTOMERS_SQL, [identity.orgId, FORM_LIST_LIMIT])).rows,
          products: (await client.query<{ name: string; price: number }>(FORM_PRODUCTS_SQL, [identity.orgId, FORM_LIST_LIMIT])).rows,
        }));
        return {
          content: [{ type: "text" as const, text: `${customers.length} customers and ${products.length} products for the order form.` }],
          structuredContent: { customers, products },
        };
      }),
  );
}
