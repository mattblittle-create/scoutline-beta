import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    { ok: false, error: "This editor has moved. Open the player or linked-parent profile editor to save changes." },
    { status: 410 },
  );
}
