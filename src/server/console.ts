import type { LogEntry } from "@/lib/types";
import { runtime } from "./runtime";

/** The latest log entries of every ticket and triage run, oldest first — what the console shows before the live stream. */
export function recentActivity(limit = 600): LogEntry[] {
  return runtime().store.recentLogs(limit);
}
