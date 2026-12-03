import { NextResponse } from "next/server";
import { applyDuePlayerPlanChanges } from "@/lib/billing/playerDeferredPlanChanges";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }
  await applyDuePlayerPlanChanges(new Date());
  return NextResponse.json({ ok: true });
}
