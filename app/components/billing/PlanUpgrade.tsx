"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { planTierLabelFromDb } from "@/lib/billing/plans";
import type { UpgradePlan } from "@/lib/billing/playerPlanUpgradeQuote";
import type { PlanChangeKind } from "@/lib/billing/playerDeferredPlanChanges";

export const PLAN_UPGRADED_EVENT = "scoutline:plan-upgraded";
const PLAN_UPGRADE_FAILED_EVENT = "scoutline:plan-upgrade-failed";
export const PlayerUpgradeScope = createContext<string | null>(null);

type Quote = {
  fromPlan: UpgradePlan | "REDSHIRT";
  plan: UpgradePlan | "REDSHIRT";
  kind: PlanChangeKind;
  cadence?: "monthly" | "annual";
  amountCents: number;
  cardFeeCents: number;
  monthlyCents: number;
  monthlyIncreaseCents: number;
  monthlyFeeCents: number;
  renewalAt: string;
  paymentLast4: string | null;
  canCharge: boolean;
  approvalEnabled: boolean;
  isParent: boolean;
  playerProfileId: string;
};

type UpgradeResponse = {
  ok: boolean;
  error?: string;
  quote?: Quote;
  status?: string;
  requestId?: string;
  playerProfileId?: string;
  plan?: UpgradePlan;
  effectiveAt?: string;
};

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const dates = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });
const money = (cents: number) => usd.format(cents / 100);

async function submitUpgrade(body: Record<string, unknown>): Promise<UpgradeResponse> {
  const response = await fetch("/api/player/billing/upgrade", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.json();
}

const pendingPolls = new Map<string, number>();

function watchParentApproval(requestId: string) {
  if (pendingPolls.has(requestId)) return;
  const timer = window.setInterval(async () => {
    try {
      const data = await submitUpgrade({ action: "status", requestId });
      if (!["APPROVED", "SCHEDULED", "FAILED", "EXPIRED", "SUPERSEDED"].includes(data.status ?? "")) return;
      window.clearInterval(timer);
      pendingPolls.delete(requestId);
      const type = data.status === "APPROVED" ? PLAN_UPGRADED_EVENT : PLAN_UPGRADE_FAILED_EVENT;
      window.dispatchEvent(new CustomEvent(type, { detail: { ...data, requestId } }));
    } catch {
      // The next check can recover from a temporary network failure.
    }
  }, 10000);
  pendingPolls.set(requestId, timer);
}

export function PlanUpgrade({ feature, plan, kind = "UPGRADE", requestId, onClose }: {
  feature: string;
  plan?: UpgradePlan | "REDSHIRT";
  kind?: PlanChangeKind;
  requestId?: string;
  onClose?: () => void;
}) {
  const profileId = useContext(PlayerUpgradeScope);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingId, setPendingId] = useState("");

  async function review() {
    setBusy(true);
    setError("");
    try {
      const data = await submitUpgrade({ action: "quote", plan, kind, requestId, playerProfileId: profileId });
      if (!data.ok || !data.quote) throw new Error(data.error || "Unable to load pricing.");
      setQuote(data.quote);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load pricing.");
    } finally {
      setBusy(false);
    }
  }

  function unlock(data: UpgradeResponse) {
    window.dispatchEvent(new CustomEvent(PLAN_UPGRADED_EVENT, { detail: data }));
    setNotice("Plan upgraded. Your new features are available.");
  }

  async function confirm() {
    if (!quote || busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await submitUpgrade({ action: quote.isParent ? "approve" : "request", plan: quote.plan, kind: quote.kind, requestId, playerProfileId: quote.playerProfileId, confirmation: quote });
      if (data.quote) setQuote(data.quote);
      if (!data.ok) throw new Error(data.error || "Unable to complete the plan upgrade.");
      if (data.status === "APPROVED") unlock(data);
      if (data.status === "SCHEDULED" && data.effectiveAt) setNotice(`Approved. This change is scheduled for ${dates.format(new Date(data.effectiveAt))}.`);
      if (data.status === "AWAITING_APPROVAL") {
        setPendingId(data.requestId || "");
        if (data.requestId) watchParentApproval(data.requestId);
        setNotice("Your linked parent has a ScoutLine notification, and an email is queued. Your current plan stays active while the request is waiting for approval.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to complete the plan upgrade.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!pendingId) return;
    function onResult(event: Event) {
      const data = (event as CustomEvent<UpgradeResponse>).detail;
      if (data?.requestId !== pendingId) return;
      setNotice(data.status === "APPROVED" ? "Plan updated." : data.status === "SCHEDULED" && data.effectiveAt ? `Approved. This change is scheduled for ${dates.format(new Date(data.effectiveAt))}.` : "The plan change did not complete. Your current plan is still active.");
      setPendingId("");
    }
    window.addEventListener(PLAN_UPGRADED_EVENT, onResult);
    window.addEventListener(PLAN_UPGRADE_FAILED_EVENT, onResult);
    return () => {
      window.removeEventListener(PLAN_UPGRADED_EVENT, onResult);
      window.removeEventListener(PLAN_UPGRADE_FAILED_EVENT, onResult);
    };
  }, [pendingId]);

  const planName = planTierLabelFromDb(quote?.plan ?? plan ?? "ALL_AMERICAN");
  const isUpgrade = (quote?.kind ?? kind) === "UPGRADE";
  const isCancel = (quote?.kind ?? kind) === "CANCEL";
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <h2 style={{ margin: 0 }}>{requestId ? "Review player billing change" : isUpgrade ? `Unlock ${feature}` : isCancel ? "Cancel ScoutLine account" : `Move to ${planName}`}</h2>
      {!quote && !requestId && <p style={{ margin: 0 }}>{isUpgrade ? `${feature} requires ${planName}. Review the price before continuing.` : "Review the effective date and billing details before continuing."}</p>}
      {quote && (
        <dl style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "8px 16px", margin: 0 }}>
          {!isCancel && <><dt>New plan</dt><dd style={{ margin: 0 }}>{planName}</dd></>}
          {isUpgrade && <><dt>Plan price increase</dt><dd style={{ margin: 0 }}>{money(quote.monthlyIncreaseCents)} per month</dd></>}
          <dt>Charge today{quote.cardFeeCents > 0 ? " with card fee" : ""}</dt><dd style={{ margin: 0 }}>{money(quote.amountCents + quote.cardFeeCents)}</dd>
          <dt>{isUpgrade ? "Renewal on" : "Effective"} {dates.format(new Date(quote.renewalAt))}</dt><dd style={{ margin: 0 }}>{isCancel ? "Renewals stop" : `${money(quote.monthlyCents + quote.monthlyFeeCents)} per ${quote.cadence === "annual" ? "year" : "month"}`}</dd>
          {quote.isParent && quote.paymentLast4 && <><dt>Payment method</dt><dd style={{ margin: 0 }}>Card ending {quote.paymentLast4}</dd></>}
        </dl>
      )}
      {isUpgrade && quote?.fromPlan === "WALK_ON" && (
        <small>Today’s plan charge is prorated. You pay only the price difference for the days left in your current billing cycle. Your renewal date stays the same, and the new monthly price starts on that date.</small>
      )}
      {quote && !isUpgrade && <small>{isCancel ? "Current access continues until the effective date. Future renewals stop, and the unused part of a paid period is not refunded." : "The current plan stays active through the paid period. The lower price and feature limits start on the effective date."}</small>}
      {isUpgrade && quote && quote.isParent && !quote.canCharge && <p style={{ margin: 0 }}>Add an eligible credit or debit card using <a href={`/dashboard/player/profile/billing/update-method?playerProfileId=${encodeURIComponent(quote.playerProfileId)}`} target="_blank" rel="noopener">secure payment setup</a>, then refresh this quote.</p>}
      {quote && !quote.approvalEnabled && <p style={{ margin: 0 }}>In-place payments are currently unavailable.</p>}
      {quote && !quote.isParent && !notice && <small>Your parent will review the billing details before approving.</small>}
      {error && <p role="alert" style={{ margin: 0, color: "#991b1b" }}>{error}</p>}
      {notice && <p role="status" style={{ margin: 0 }}>{notice}</p>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {!quote && <button type="button" disabled={busy} onClick={review}>{busy ? "Loading…" : requestId || !isUpgrade ? "Review billing details" : "Upgrade plan"}</button>}
        {quote && !notice && quote.approvalEnabled && (!quote.isParent || !isUpgrade || quote.canCharge) && (
          <button type="button" disabled={busy} onClick={confirm}>{busy ? "Processing…" : quote.isParent ? isUpgrade ? "Approve plan change and price increase" : isCancel ? "Approve cancellation" : "Approve downgrade" : "Send approval request to parent"}</button>
        )}
        {isUpgrade && quote && quote.isParent && !quote.canCharge && <button type="button" disabled={busy} onClick={review}>Refresh quote</button>}
        {onClose && <button type="button" disabled={busy} onClick={onClose}>{notice ? "Done" : "Close"}</button>}
      </div>
    </div>
  );
}

export function LockedPlanFeature({ feature, plan, children, compact = false }: { feature: string; plan: UpgradePlan; children?: ReactNode; compact?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const tip = `${feature} requires ${planTierLabelFromDb(plan)}.`;
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  return (
    <div style={{ display: compact ? "inline-block" : "grid", position: "relative", gap: 8 }}>
      {children && <fieldset disabled style={{ border: 0, padding: 0, margin: 0, minWidth: 0, opacity: 0.65, pointerEvents: "none" }}>{children}</fieldset>}
      <button type="button" title={tip} aria-label={`Unlock ${feature}`} onClick={() => setOpen(true)} style={children ? { position: "absolute", inset: 0, background: "transparent", border: 0, cursor: "pointer" } : undefined}>
        {!children && (compact ? "☆" : `${feature} · Upgrade plan`)}
      </button>
      {children && <small>{tip}</small>}
      {open && <dialog ref={dialog} aria-label={`Upgrade for ${feature}`} onClose={() => setOpen(false)} style={{ width: "min(440px, 90vw)", padding: 24, border: "1px solid #cbd5e1", borderRadius: 12 }}>
        <PlanUpgrade feature={feature} plan={plan} onClose={() => dialog.current?.close()} />
      </dialog>}
    </div>
  );
}

export function PlanFeature({ allowed, feature, plan, children }: { allowed: boolean; feature: string; plan: UpgradePlan; children: ReactNode }) {
  return allowed ? children : <LockedPlanFeature feature={feature} plan={plan}>{children}</LockedPlanFeature>;
}

export function BillingPlanChangeControl({ playerProfileId, kind, plan, disabled = false, label = kind === "CANCEL" ? "Cancel account" : `Move to ${planTierLabelFromDb(plan ?? "REDSHIRT")}` }: {
  playerProfileId: string;
  kind: "UPGRADE" | "DOWNGRADE" | "CANCEL";
  plan?: "REDSHIRT" | UpgradePlan;
  disabled?: boolean;
  label?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  return (
    <>
      <button type="button" disabled={disabled} onClick={() => setOpen(true)}>{label}</button>
      {open && <dialog ref={dialog} onClose={() => setOpen(false)} aria-label={label} style={{ width: "min(440px, 90vw)", padding: 24, border: "1px solid #cbd5e1", borderRadius: 12 }}>
        <PlayerUpgradeScope.Provider value={playerProfileId}>
          <PlanUpgrade feature={kind === "UPGRADE" ? `${planTierLabelFromDb(plan ?? "WALK_ON")} features` : label} plan={plan} kind={kind} onClose={() => dialog.current?.close()} />
        </PlayerUpgradeScope.Provider>
      </dialog>}
    </>
  );
}
