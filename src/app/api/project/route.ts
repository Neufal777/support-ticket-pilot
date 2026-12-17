import { NextResponse } from "next/server";
import { publicProject } from "@/server/project";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

/** What the browser needs from the project profile: names, labels, Jira conventions, comment checks. */
export async function GET() {
  return NextResponse.json({ ...publicProject(), jiraBaseUrl: getSettings().jira.baseUrl });
}
