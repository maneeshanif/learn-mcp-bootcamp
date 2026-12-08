import type { Client } from "pg";

/**
 * Sample data for the step 21 client: a neighbourhood medical store in Karachi (see CLIENT.md). Everything here is
 * made up: the distributors are fictional, the medicines are generic names (no brands), and the costs are rough
 * Rupee figures for a demo, not a price list. Expiry dates are counted from TODAY, so the demo always has something
 * expired, something expiring this month and something safe, whenever you run it.
 *
 * `costPkr` goes into products.price, which the inventory tools treat as today's buying cost (it is copied onto each
 * purchase order line). `batches` give [batch number, days from today to expiry, units]; a product with no batches
 * shows that stock counted before batch tracking simply has no expiry on record.
 */
type Item = {
  name: string; category: string; costPkr: number; supplier: string;
  onHand: number; reorderPoint: number; reorderQty: number; batches: [string, number, number][];
};

export const PHARMACY_SUPPLIERS = [
  { name: "Shifa Medical Distributors", email: "orders@shifa-distributors.example", leadDays: 1, terms: "Weekly credit, settled every Saturday. Near-expiry stock can be returned up to 3 months before expiry." },
  { name: "Indus Pharma Supply", email: "booking@indus-pharma.example", leadDays: 2, terms: "Cash on delivery. 2% discount on orders over Rs 50,000. Expired stock replaced only against the original invoice." },
  { name: "Clifton Health Wholesale", email: "sales@clifton-health.example", leadDays: 3, terms: "15 days credit. Cold-chain items (insulin) are not returnable." },
  { name: "Saddar Surgical & Baby Care", email: "orders@saddar-surgical.example", leadDays: 4, terms: "Cash only. Minimum order Rs 10,000." },
];

export const PHARMACY_ITEMS: Item[] = [
  { name: "Paracetamol 500mg tablets (strip of 10)", category: "Pain and fever", costPkr: 25, supplier: "Shifa Medical Distributors", onHand: 180, reorderPoint: 100, reorderQty: 300, batches: [["PCM-2405", 40, 60], ["PCM-2411", 300, 120]] },
  { name: "Ibuprofen 400mg tablets (strip of 10)", category: "Pain and fever", costPkr: 45, supplier: "Shifa Medical Distributors", onHand: 35, reorderPoint: 40, reorderQty: 120, batches: [["IBU-2402", -5, 10], ["IBU-2409", 200, 25]] },
  { name: "Paracetamol syrup 120ml", category: "Pain and fever", costPkr: 85, supplier: "Shifa Medical Distributors", onHand: 22, reorderPoint: 30, reorderQty: 60, batches: [["PCS-2403", 25, 12], ["PCS-2410", 260, 10]] },
  { name: "Cetirizine 10mg tablets (strip of 10)", category: "Allergy, cough and cold", costPkr: 35, supplier: "Shifa Medical Distributors", onHand: 60, reorderPoint: 40, reorderQty: 120, batches: [["CET-2410", 330, 60]] },
  { name: "Vitamin C 500mg tablets (bottle of 30)", category: "Vitamins", costPkr: 260, supplier: "Shifa Medical Distributors", onHand: 25, reorderPoint: 10, reorderQty: 24, batches: [["VTC-2501", 400, 25]] },
  { name: "Multivitamin syrup 120ml", category: "Vitamins", costPkr: 230, supplier: "Shifa Medical Distributors", onHand: 8, reorderPoint: 12, reorderQty: 36, batches: [["MVS-2402", 10, 8]] },
  { name: "ORS sachet (1 litre)", category: "Stomach and digestion", costPkr: 20, supplier: "Indus Pharma Supply", onHand: 140, reorderPoint: 100, reorderQty: 300, batches: [["ORS-2406", 75, 140]] },
  { name: "Omeprazole 20mg capsules (strip of 14)", category: "Stomach and digestion", costPkr: 120, supplier: "Indus Pharma Supply", onHand: 18, reorderPoint: 25, reorderQty: 60, batches: [["OMP-2404", 55, 18]] },
  { name: "Antacid suspension 120ml", category: "Stomach and digestion", costPkr: 110, supplier: "Indus Pharma Supply", onHand: 30, reorderPoint: 20, reorderQty: 48, batches: [["ANT-2407", 150, 30]] },
  { name: "Loperamide 2mg capsules (strip of 10)", category: "Stomach and digestion", costPkr: 40, supplier: "Indus Pharma Supply", onHand: 15, reorderPoint: 10, reorderQty: 30, batches: [["LOP-2401", -20, 5], ["LOP-2408", 180, 10]] },
  { name: "Cough syrup (dextromethorphan) 120ml", category: "Allergy, cough and cold", costPkr: 140, supplier: "Indus Pharma Supply", onHand: 14, reorderPoint: 24, reorderQty: 48, batches: [["COF-2403", 45, 14]] },
  { name: "Amoxicillin 500mg capsules (strip of 10)", category: "Prescription: antibiotics", costPkr: 160, supplier: "Clifton Health Wholesale", onHand: 12, reorderPoint: 20, reorderQty: 50, batches: [["AMX-2405", 85, 12]] },
  { name: "Azithromycin 500mg tablets (strip of 3)", category: "Prescription: antibiotics", costPkr: 210, supplier: "Clifton Health Wholesale", onHand: 9, reorderPoint: 15, reorderQty: 40, batches: [["AZI-2402", 20, 9]] },
  { name: "Metformin 500mg tablets (strip of 10)", category: "Prescription: diabetes and BP", costPkr: 55, supplier: "Clifton Health Wholesale", onHand: 95, reorderPoint: 60, reorderQty: 150, batches: [["MET-2409", 240, 95]] },
  { name: "Amlodipine 5mg tablets (strip of 10)", category: "Prescription: diabetes and BP", costPkr: 70, supplier: "Clifton Health Wholesale", onHand: 48, reorderPoint: 40, reorderQty: 100, batches: [["AML-2406", 120, 48]] },
  { name: "Insulin (regular) 100 IU/ml vial", category: "Prescription: diabetes and BP", costPkr: 950, supplier: "Clifton Health Wholesale", onHand: 6, reorderPoint: 5, reorderQty: 12, batches: [["INS-2404", 50, 6]] },
  { name: "Blood glucose test strips (box of 50)", category: "Prescription: diabetes and BP", costPkr: 1800, supplier: "Clifton Health Wholesale", onHand: 3, reorderPoint: 5, reorderQty: 10, batches: [["GTS-2404", 35, 3]] },
  { name: "Calcium + Vitamin D tablets (bottle of 30)", category: "Vitamins", costPkr: 380, supplier: "Clifton Health Wholesale", onHand: 20, reorderPoint: 10, reorderQty: 24, batches: [] },
  { name: "Baby formula stage 1 (400g)", category: "Baby care", costPkr: 2100, supplier: "Saddar Surgical & Baby Care", onHand: 7, reorderPoint: 10, reorderQty: 24, batches: [["BFM-2403", 65, 7]] },
  { name: "Gripe water 150ml", category: "Baby care", costPkr: 120, supplier: "Saddar Surgical & Baby Care", onHand: 20, reorderPoint: 15, reorderQty: 40, batches: [["GRW-2402", 30, 20]] },
  { name: "Baby diapers size 3 (pack of 40)", category: "Baby care", costPkr: 1650, supplier: "Saddar Surgical & Baby Care", onHand: 12, reorderPoint: 10, reorderQty: 30, batches: [] },
  { name: "Cotton bandage 4 inch (roll)", category: "First aid", costPkr: 60, supplier: "Saddar Surgical & Baby Care", onHand: 50, reorderPoint: 30, reorderQty: 100, batches: [] },
  { name: "Antiseptic liquid 500ml", category: "First aid", costPkr: 420, supplier: "Saddar Surgical & Baby Care", onHand: 16, reorderPoint: 10, reorderQty: 24, batches: [["ANS-2409", 500, 16]] },
  { name: "Disposable syringes 5ml (box of 100)", category: "First aid", costPkr: 1100, supplier: "Saddar Surgical & Baby Care", onHand: 4, reorderPoint: 5, reorderQty: 10, batches: [["SYR-2501", 700, 4]] },
];

/**
 * Loads the medical store into one company. Call it inside a transaction: it sets the company the same way the Worker
 * does (set_config with is_local = true), so row-level security checks every row. Refuses a company that already has
 * suppliers, so running it twice changes nothing.
 */
export async function seedPharmacy(client: Client, orgId: string): Promise<{ suppliers: number; products: number; batches: number; low_items: number; expired_batches: number }> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const existing = await client.query("SELECT 1 FROM suppliers WHERE org_id = $1 LIMIT 1", [orgId]);
  if (existing.rowCount) throw new Error(`Company ${orgId} already has suppliers. Nothing was changed.`);

  const items = PHARMACY_ITEMS;
  await client.query(
    "INSERT INTO suppliers (org_id, name, email, lead_days, terms) SELECT $1, n, e, d, t FROM unnest($2::text[], $3::text[], $4::int[], $5::text[]) AS x(n, e, d, t)",
    [orgId, PHARMACY_SUPPLIERS.map((s) => s.name), PHARMACY_SUPPLIERS.map((s) => s.email), PHARMACY_SUPPLIERS.map((s) => s.leadDays), PHARMACY_SUPPLIERS.map((s) => s.terms)],
  );
  await client.query(
    "INSERT INTO categories (org_id, name) SELECT $1, n FROM unnest($2::text[]) AS n ON CONFLICT (org_id, name) DO NOTHING",
    [orgId, [...new Set(items.map((i) => i.category))]],
  );
  await client.query(
    `INSERT INTO products (org_id, category_id, name, price)
     SELECT $1, c.category_id, t.name, t.price
       FROM unnest($2::text[], $3::numeric[], $4::text[]) AS t(name, price, category)
       JOIN categories c ON c.org_id = $1 AND c.name = t.category`,
    [orgId, items.map((i) => i.name), items.map((i) => i.costPkr), items.map((i) => i.category)],
  );
  await client.query(
    `INSERT INTO stock_levels (org_id, product_id, supplier_id, on_hand, reorder_point, reorder_qty)
     SELECT $1, p.product_id, s.supplier_id, t.on_hand, t.reorder_point, t.reorder_qty
       FROM unnest($2::text[], $3::text[], $4::int[], $5::int[], $6::int[]) AS t(name, supplier, on_hand, reorder_point, reorder_qty)
       JOIN products  p ON p.org_id = $1 AND p.name = t.name
       JOIN suppliers s ON s.org_id = $1 AND s.name = t.supplier`,
    [orgId, items.map((i) => i.name), items.map((i) => i.supplier), items.map((i) => i.onHand), items.map((i) => i.reorderPoint), items.map((i) => i.reorderQty)],
  );
  const batches = items.flatMap((i) => i.batches.map(([no, days, qty]) => ({ product: i.name, no, days, qty })));
  await client.query(
    `INSERT INTO stock_batches (org_id, product_id, batch_no, expiry_date, quantity)
     SELECT $1, p.product_id, t.batch_no, current_date + t.days, t.quantity
       FROM unnest($2::text[], $3::text[], $4::int[], $5::int[]) AS t(product, batch_no, days, quantity)
       JOIN products p ON p.org_id = $1 AND p.name = t.product`,
    [orgId, batches.map((b) => b.product), batches.map((b) => b.no), batches.map((b) => b.days), batches.map((b) => b.qty)],
  );

  const counts = await client.query(
    `SELECT (SELECT count(*) FROM suppliers     WHERE org_id = $1)::int AS suppliers,
            (SELECT count(*) FROM stock_levels  WHERE org_id = $1)::int AS products,
            (SELECT count(*) FROM stock_batches WHERE org_id = $1)::int AS batches,
            (SELECT count(*) FROM stock_levels  WHERE org_id = $1 AND on_hand <= reorder_point)::int AS low_items,
            (SELECT count(*) FROM stock_batches WHERE org_id = $1 AND expiry_date < current_date)::int AS expired_batches`,
    [orgId],
  );
  return counts.rows[0];
}
