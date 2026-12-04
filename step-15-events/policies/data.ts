/**
 * Sample sales policies for two companies (book lesson 19.13). Each document is a title and numbered rules,
 * one rule per line, so `npm run embed` can turn each rule into one passage. The rule numbered N sits on line N + 2
 * (line 1 is the heading, line 2 is blank), and that line number is what a search cites.
 *
 * The two companies disagree on purpose, so you can see that each company gets its OWN rule:
 *   standard  (the shared-database company)  allows 10% off without approval;
 *   acme      (the dedicated-database company) allows only 5%.
 */
export type PolicyDocument = { id: string; title: string; text: string };

const doc = (id: string, title: string, rules: string[]): PolicyDocument => ({
  id,
  title,
  text: [`# ${title}`, "", ...rules.map((rule, i) => `${i + 1}. ${rule}`)].join("\n"),
});

export const POLICY_SETS: Record<string, PolicyDocument[]> = {
  standard: [
    doc("discounts", "Discount policy", [
      "Sales reps may give up to 10% discount on any order without approval.",
      "A discount between 10% and 15% needs approval from the sales manager before it is quoted.",
      "A new customer may get at most 5% off their first order.",
      "Discounts cannot be combined with the festive season promotion.",
      "Orders above PKR 500,000 qualify for volume pricing set by the finance team.",
    ]),
    doc("returns", "Returns policy", [
      "Unopened items can be returned within 14 days of delivery for a full refund.",
      "Opened items cannot be returned unless they are damaged or faulty.",
      "Perishable goods such as juice must be reported within 24 hours of delivery.",
      "Refunds are paid back to the customer's account within 7 working days.",
      "The customer pays return shipping unless the item was wrong or damaged.",
    ]),
    doc("credit-terms", "Credit terms", [
      "New customers pay in advance for their first three orders.",
      "Approved customers get 30 days of credit up to their credit limit.",
      "Orders are paused when an invoice is more than 45 days overdue, until the balance is paid.",
      "Payments received after 30 days carry a late fee of 2% a month.",
      "Credit limits are reviewed every quarter by the finance manager.",
    ]),
  ],
  acme: [
    doc("discounts", "Discount policy", [
      "Sales reps may give up to 5% discount on any order without approval.",
      "A discount between 5% and 10% needs approval from the regional director before it is quoted.",
      "A new customer gets no discount on their first order.",
      "Discounts cannot be combined with the distributor rebate programme.",
      "Orders above PKR 2,000,000 qualify for a contract price negotiated by the head office.",
    ]),
    doc("returns", "Returns policy", [
      "Unopened cartons can be returned within 30 days of delivery for a full refund.",
      "Opened cartons cannot be returned unless the whole batch is faulty.",
      "Cold-chain goods such as dairy must be reported within 12 hours of delivery.",
      "Refunds are paid as a credit note within 14 working days.",
      "Acme pays return shipping when the fault is reported within 7 days of delivery.",
    ]),
    doc("credit-terms", "Credit terms", [
      "New distributors pay in advance for their first five orders.",
      "Approved distributors get 60 days of credit up to their credit limit.",
      "Orders are paused when an invoice is more than 75 days overdue, until the balance is paid.",
      "Payments received after 60 days carry a late fee of 1.5% a month.",
      "Credit limits are reviewed twice a year by the head office finance team.",
    ]),
  ],
};
