"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BillingPlanChangeControl, PLAN_UPGRADED_EVENT } from "@/app/components/billing/PlanUpgrade";
import { getBasePriceCents, planTierLabelFromDb, type Cadence } from "@/lib/billing/plans";
import BillingDiscountCodeRedeem from "../../../team/billing/BillingDiscountCodeRedeem";

const plans = ["REDSHIRT", "WALK_ON", "ALL_AMERICAN"] as const;
type PlayerPlan = typeof plans[number];
type DiscountPreview = { code: string; discountAmountCents: number; totalCents: number };
type ActiveDiscount = { code: string; type: string; value: number; endsAt: string | null };

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const box = { padding: 12, border: "1px solid #e5e7eb", borderRadius: 12 };

export default function PlayerPlanSummary({ profileId, currentPlan, cadence, currentTotal, activeDiscount, cancelScheduled }: {
  profileId: string;
  currentPlan: PlayerPlan;
  cadence: Cadence;
  currentTotal: number;
  activeDiscount: ActiveDiscount | null;
  cancelScheduled: boolean;
}) {
  const [plan, setPlan] = useState(currentPlan);
  const [preview, setPreview] = useState<DiscountPreview | null>(null);
  const router = useRouter();
  useEffect(() => {
    const refresh = () => router.refresh();
    window.addEventListener(PLAN_UPGRADED_EVENT, refresh);
    return () => window.removeEventListener(PLAN_UPGRADED_EVENT, refresh);
  }, [router]);
  const changed = plan !== currentPlan;
  const base = getBasePriceCents(plan, cadence);
  const total = changed ? preview?.totalCents ?? base : currentTotal;
  const discount = changed ? preview?.discountAmountCents ?? 0 : Math.max(0, base - total);
  const code = changed ? preview?.code : activeDiscount?.code;
  const kind = plans.indexOf(plan) > plans.indexOf(currentPlan) ? "UPGRADE" : "DOWNGRADE";

  return (
    <>
      <section style={{ ...box, marginTop: 14, background: "#fff" }} aria-label="Plan Summary">
        <h2 style={{ fontSize: 16, margin: "0 0 10px" }}>Plan Summary</h2>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <label style={{ ...box, display: "grid", gap: 6 }}>
            Plan
            <select value={plan} onChange={(event) => {
              setPlan(event.target.value as PlayerPlan);
              setPreview(null);
            }}>
              {plans.map((option) => (
                <option key={option} value={option}>{planTierLabelFromDb(option)}{option === currentPlan ? " (current)" : ""}</option>
              ))}
            </select>
          </label>
          <div style={box}>Cadence<br /><strong>{cadence === "annual" ? "Annual" : "Monthly"}</strong></div>
          <div style={box}>Base Price<br /><strong>{money.format(base / 100)}</strong></div>
          <div style={box} aria-live="polite">Discount<br /><strong>{money.format(discount ? -discount / 100 : 0)}{code ? ` (${code})` : ""}</strong></div>
          <div style={{ ...box, gridColumn: "1 / -1" }} aria-live="polite">
            Total Due{changed ? " (plan estimate)" : ""}<br /><strong>{money.format(total / 100)}</strong>
            <p>Credit card payments include a 3% processing fee. Debit card payments have no processing fee.</p>
            {changed && <p>Review the plan change for the effective date and any prorated charge.</p>}
          </div>
        </div>
        {changed && !cancelScheduled && (
          <div style={{ marginTop: 12 }}>
            {activeDiscount || (preview && preview.totalCents !== base) ? (
              <p>Contact ScoutLine billing to change plans with a discount.</p>
            ) : (
              <BillingPlanChangeControl key={plan} playerProfileId={profileId} kind={kind} plan={plan} label="Review plan change" />
            )}
          </div>
        )}
      </section>
      <div style={{ marginTop: 14 }}>
        <BillingDiscountCodeRedeem
          key={plan}
          targetType="PLAYER"
          targetId={profileId}
          planTier={plan}
          cadence={cadence}
          current={activeDiscount}
          preview={changed}
          onPreview={setPreview}
        />
      </div>
    </>
  );
}
