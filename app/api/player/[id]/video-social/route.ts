import { NextResponse } from "next/server";

function retired() {
  return NextResponse.json(
    { ok: false, error: "Use the current player profile editor to view or update videos." },
    { status: 410 },
  );
}

export const GET = retired;
export const PUT = retired;
