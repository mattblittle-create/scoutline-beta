"use client";

import Link from "next/link";
import { BillingPlanChangeControl } from "@/app/components/billing/PlanUpgrade";

export default function ParentBillingActions({ playerProfileId, currentPlan, cancelRequested, cancelEffectiveAt }: {
  playerProfileId: string;
  currentPlan: "REDSHIRT" | "WALK_ON" | "ALL_AMERICAN" | "TEAM";
  cancelRequested: boolean;
  cancelEffectiveAt?: string | null;
}) {
  const date = cancelEffectiveAt ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" }).format(new Date(cancelEffectiveAt)) : null;
  return (
    <section style={{ border: "1px solid #e5e7eb", borderRadius: 18, background: "#fff", padding: 18, display: "grid", gap: 14 }}>
      <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Billing Actions</h2>
      {cancelRequested && <p style={{ margin: 0 }}>{date ? `Cancellation is scheduled for ${date}.` : "Cancellation has already been requested."}</p>}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
        <Link href={`/dashboard/player/profile/billing?playerProfileId=${encodeURIComponent(playerProfileId)}`}>Manage Billing</Link>
        <BillingPlanChangeControl playerProfileId={playerProfileId} kind="CANCEL" disabled={cancelRequested} />
        {!cancelRequested && currentPlan === "ALL_AMERICAN" && <BillingPlanChangeControl playerProfileId={playerProfileId} kind="DOWNGRADE" plan="WALK_ON" />}
        {!cancelRequested && (currentPlan === "WALK_ON" || currentPlan === "ALL_AMERICAN") && <BillingPlanChangeControl playerProfileId={playerProfileId} kind="DOWNGRADE" plan="REDSHIRT" />}
      </div>
    </section>
  );
}
