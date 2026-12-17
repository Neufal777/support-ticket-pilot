import { NextResponse } from "next/server";
import type { Settings } from "@/lib/types";
import { runtime } from "@/server/runtime";
import { getMaskedSettings, updateSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(getMaskedSettings());
}

export async function PUT(req: Request) {
  const patch = (await req.json()) as Partial<Settings>;
  updateSettings(patch);
  // A fixed token or path should unblock stages that were retrying against it.
  runtime().pipeline.syncAll();
  return NextResponse.json(getMaskedSettings());
}
