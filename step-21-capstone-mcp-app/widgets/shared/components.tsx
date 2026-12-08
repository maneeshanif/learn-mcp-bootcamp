import type { ReactNode } from "react";
import { AlertIcon } from "./Icons";

/**
 * The small widget library (step 19). Every screen is built from these parts, so props, spacing and theming stay the same
 * everywhere, and a new screen is mostly composition:
 *   ErrorCard / LoadingCard   what to show when the host or the tool fails, or the result has not arrived yet
 *   KpiCard / KpiGrid         one headline number with its change
 *   BarChart                  columns (a time series) or rows (a ranking), with a table twin for screen readers
 *   DataTable                 a plain table with typed columns (sorting stays in the widgets that need it)
 *   Section                   a titled block inside a bigger screen
 * Keep this file free of tool names and data shapes: those belong in each screen.
 */

export function ErrorCard({ text }: { text: string }) {
  return (
    <div className="card">
      <div className="alert error" role="alert">
        <AlertIcon />
        {text}
      </div>
    </div>
  );
}

/** Grey placeholder lines shown until the tool result arrives. `label` is read out to screen readers. */
export function LoadingCard({ label, lines = 3 }: { label: string; lines?: number }) {
  return (
    <div className="card skel" aria-busy="true" aria-label={label}>
      <i style={{ width: "40%", height: 18 }} />
      {Array.from({ length: lines }, (_, n) => (
        <i key={n} style={n === lines - 1 ? { width: "60%" } : undefined} />
      ))}
    </div>
  );
}

export function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="section">
      <div className="head">
        <h2 className="section-title">{title}</h2>
        {hint && <span className="sub">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

/** `note`, when given, replaces the change line (for snapshot numbers, such as stock on hand, that have no earlier period). */
export type KpiProps = { label: string; value: string; changePct: number | null; compareLabel?: string; note?: string };

/** A headline number. The change is shown with an arrow AND words, so colour is never the only signal. */
export function KpiCard({ label, value, changePct, compareLabel = "vs previous period", note }: KpiProps) {
  const dir = changePct === null ? "flat" : changePct > 0 ? "up" : changePct < 0 ? "down" : "flat";
  return (
    <div className="kpi">
      <span className="kpi-label">{label}</span>
      <span className="kpi-value">{value}</span>
      <span className={`kpi-delta ${dir}`}>
        {note ?? (changePct === null ? "No earlier period to compare" : `${dir === "up" ? "▲" : dir === "down" ? "▼" : "•"} ${Math.abs(changePct)}% ${compareLabel}`)}
      </span>
    </div>
  );
}

export function KpiGrid({ items }: { items: KpiProps[] }) {
  return (
    <div className="kpis">
      {items.map((k) => (
        <KpiCard key={k.label} {...k} />
      ))}
    </div>
  );
}

export type BarItem = { label: string; value: number; short: string; full: string; share?: number };

/** `columns` for a series over time (oldest first), `rows` for a ranking (biggest first). The highest bar is highlighted. */
export function BarChart({ items, variant, ariaLabel, caption }: { items: BarItem[]; variant: "columns" | "rows"; ariaLabel: string; caption: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  const topIndex = items.reduce((best, g, i, all) => (g.value > all[best]!.value ? i : best), 0);
  return (
    <>
      {variant === "columns" ? (
        <div role="img" aria-label={ariaLabel}>
          <div className="plot">
            {items.map((g, i) => (
              <div className={`col${i === topIndex ? " top" : ""}`} key={g.label} title={`${g.label}: ${g.full}`}>
                <span className="col-num">{g.short}</span>
                <div className="col-fill" style={{ height: `${Math.max(2, (g.value / max) * 82)}%`, ["--i" as string]: i }} />
              </div>
            ))}
          </div>
          <div className="col-names">
            {items.map((g) => (
              <div key={g.label}>{g.label}</div>
            ))}
          </div>
        </div>
      ) : (
        <div className="rank" role="img" aria-label={ariaLabel}>
          {items.map((g, i) => (
            <div className={`rank-row${i === topIndex ? " top" : ""}`} key={g.label} title={`${g.label}: ${g.full}`}>
              <span className="rank-label">{g.label}</span>
              <div className="rank-track">
                <div className="rank-fill" style={{ width: `${(g.value / max) * 100}%`, ["--i" as string]: i }} />
              </div>
              <span className="rank-value">{g.short}</span>
              <span className="rank-share">{g.share === undefined ? "" : `${g.share}%`}</span>
            </div>
          ))}
        </div>
      )}
      {/* The same numbers as a table for screen readers, since the bars are only a picture. */}
      <table className="sr-only">
        <caption>{caption}</caption>
        <tbody>
          {items.map((g) => (
            <tr key={g.label}>
              <td>{g.label}</td>
              <td>{g.full}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export type Column<T> = { key: string; header: string; numeric?: boolean; render: (row: T) => ReactNode };

export function DataTable<T>({ columns, rows, rowKey, empty }: { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; empty: string }) {
  if (rows.length === 0) return <p className="muted">{empty}</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.numeric ? "num" : undefined}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)}>
              {columns.map((c) => (
                <td key={c.key} className={c.numeric ? "num" : undefined}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
