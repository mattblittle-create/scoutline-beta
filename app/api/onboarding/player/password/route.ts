import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    { ok: false, error: "Use the secure password setup link sent to your email." },
    { status: 410 },
  );
}
