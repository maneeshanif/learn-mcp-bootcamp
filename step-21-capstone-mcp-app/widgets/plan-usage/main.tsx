import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { ErrorCard, LoadingCard } from "../shared/components";
import { useWidget } from "../shared/useWidget";

type Plan = {
  plan: string;
  plan_label: string;
  status: string;
  used: number;
  limit: number;
  remaining: number;
  resets_on: string;
  background_work: boolean;
  can_upgrade: boolean;
  price_usd: number | null;
};

function parse(value: unknown): Plan | null {
  const v = value as Partial<Plan> | undefined;
  return v && typeof v.plan === "string" && typeof v.limit === "number" ? (v as Plan) : null;
}

/**
 * Plan and usage. It deliberately has NO checkout, no card field and no payment button: payment happens on Stripe's own page, opened
 * from the chat (upgrade_plan), and a directory listing may not show upgrades at all. When an upgrade is possible it only says how to ask.
 */
function PlanUsage() {
  const { data, failure, connectError } = useWidget("stockroom-plan-usage", parse);
  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data) return <LoadingCard label="Loading the plan" lines={2} />;
  const pct = data.limit > 0 ? Math.min(100, Math.round((data.used / data.limit) * 100)) : 0;
  const level = pct >= 100 ? "full" : pct >= 80 ? "high" : "ok";
  return (
    <div className="card">
      <div className="head">
        <h1 className="title">{data.plan_label} plan</h1>
        <span className="sub">{data.status === "none" ? "No subscription" : data.status.replace("_", " ")}</span>
      </div>
      <div className="meter" role="progressbar" aria-valuemin={0} aria-valuemax={data.limit} aria-valuenow={Math.min(data.used, data.limit)} aria-label="Usage this month">
        <div className={`meter-fill ${level}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="insight" style={{ margin: "10px 0 4px" }}>
        <strong>{data.used.toLocaleString("en-US")}</strong> of {data.limit.toLocaleString("en-US")} units used ({pct}%). {data.remaining.toLocaleString("en-US")} left. Restarts on {data.resets_on}.
      </p>
      <p className="muted" style={{ margin: 0 }}>
        Reports and imports: {data.background_work ? "included" : "not included on this plan"}.
      </p>
      {level === "full" && <div className="alert error" role="alert">The limit for this month is reached. Tool calls are paused until it restarts{data.can_upgrade ? " or the plan is upgraded" : ""}.</div>}
      {data.can_upgrade && data.price_usd !== null && (
        <p className="muted" style={{ margin: "12px 0 0" }}>
          A company admin can ask in the chat to upgrade (from ${data.price_usd} a month). Payment happens on Stripe's own page, never here.
        </p>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlanUsage />
  </StrictMode>,
);
