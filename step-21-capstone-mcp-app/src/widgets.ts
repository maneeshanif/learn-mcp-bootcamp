import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_HTML } from "./widget-html";

/**
 * The screens (step 9). The `-v2` in each address is a cache-buster: ChatGPT keeps a screen's page by its address, so
 * after a redesign the address changes (v2, v3, ...) and every host fetches the new page.
 * Each is a React app built into ONE self-contained HTML page (npm run build:widgets).
 * The server registers each page as a `ui://` resource. A tool points at its page with `_meta.ui.resourceUri`; the
 * host (Claude, ChatGPT) reads the resource, shows it in a sandboxed frame and hands it the tool's result.
 */
export const WIDGETS = {
  ordersTable: { uri: "ui://stockroom/orders-table-v2.html", name: "Orders table", html: WIDGET_HTML.ordersTable, about: "A sortable table of orders with a Load more button." },
  salesChart: { uri: "ui://stockroom/sales-chart-v2.html", name: "Sales chart", html: WIDGET_HTML.salesChart, about: "A bar chart of sales by month, product or customer." },
  orderForm: { uri: "ui://stockroom/order-form-v2.html", name: "Order form", html: WIDGET_HTML.orderForm, about: "A form to record a new order." },
  kpiCards: { uri: "ui://stockroom/kpi-cards-v1.html", name: "KPI cards", html: WIDGET_HTML.kpiCards, about: "Headline sales numbers with their change against the previous period." },
  salesDashboard: { uri: "ui://stockroom/sales-dashboard-v1.html", name: "Sales dashboard", html: WIDGET_HTML.salesDashboard, about: "KPI cards, a monthly trend, a top-5 ranking and the latest orders on one screen." },
  planUsage: { uri: "ui://stockroom/plan-usage-v1.html", name: "Plan and usage", html: WIDGET_HTML.planUsage, about: "The company plan and this month's usage. It shows no checkout or card form." },
  taskStatus: { uri: "ui://stockroom/task-status-v1.html", name: "Task status", html: WIDGET_HTML.taskStatus, about: "Progress, the question a task asks, and the finished sales report." },
  // Step 21, Stockroom Inventory's four screens.
  stockTable: { uri: "ui://stockroom/stock-table-v1.html", name: "Stock table", html: WIDGET_HTML.stockTable, about: "Products with units on hand and reorder point, low items flagged, with a low-only filter and a name search." },
  reorderForm: { uri: "ui://stockroom/reorder-form-v1.html", name: "Reorder form", html: WIDGET_HTML.reorderForm, about: "Low items grouped by supplier with suggested quantities; a manager places one purchase order per supplier from it." },
  poCard: { uri: "ui://stockroom/po-card-v1.html", name: "Purchase-order card", html: WIDGET_HTML.poCard, about: "One purchase order with its lines, total and status, and a button to mark it received." },
  inventoryDashboard: { uri: "ui://stockroom/inventory-dashboard-v1.html", name: "Inventory dashboard", html: WIDGET_HTML.inventoryDashboard, about: "Inventory KPIs, the items most below their reorder point and the latest purchase orders on one screen." },
} as const;

/**
 * Registers the screens as resources. They are static pages with no company data in them (the data arrives with
 * each tool result), so every company gets the same bytes. Nothing here needs the caller's identity.
 *
 * `csp: {}` declares that the page loads nothing from outside: no network, no CDN. Everything it shows comes
 * from the tool result, and everything it does goes back through the host as a tool call.
 */
export function registerWidgets(server: McpServer): void {
  for (const widget of Object.values(WIDGETS)) {
    registerAppResource(
      server,
      widget.name,
      widget.uri,
      { description: widget.about, _meta: { ui: { csp: {}, prefersBorder: true } } },
      async () => ({ contents: [{ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE, text: widget.html }] }),
    );
  }
}
