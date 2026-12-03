import { POST as scheduleCancellation } from "@/app/api/player/billing/cancel/route";

export async function POST(req: Request, { params }: { params: { playerProfileId: string } }) {
  return scheduleCancellation(new Request(req.url, {
    method: "POST",
    body: JSON.stringify({ playerProfileId: params.playerProfileId }),
  }));
}
