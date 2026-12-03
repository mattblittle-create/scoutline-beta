import Link from "next/link";
import { PlanUpgrade } from "@/app/components/billing/PlanUpgrade";

export default function ParentPlanUpgradePage({ params }: { params: { requestId: string } }) {
  return (
    <main style={{ maxWidth: 640, margin: "24px auto", padding: 20 }}>
      <PlanUpgrade feature="Player plan" requestId={params.requestId} />
      <Link href="/dashboard/parent/notifications">Back to notifications</Link>
    </main>
  );
}
