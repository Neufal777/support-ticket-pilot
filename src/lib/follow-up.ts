/** A connection on a ticket that waits for the customer to re-authenticate (SCA / 2FA). */
export interface ReauthConnection {
  /** The connection's page on the platform. */
  url?: string;
  token: string;
  bank?: string;
  /** waiting: no run since the request · still-sca: a run after it still asked for SCA · reauthenticated: a run logged in. */
  state: "waiting" | "still-sca" | "reauthenticated" | "unknown";
  /** When the first good run after the request started. */
  reauthAt?: string;
  lastTask?: { id: string; startAt?: string; status: string; resultStatus?: string; harUrl?: string; ok?: boolean };
  error?: string;
}

export interface ReauthItem {
  key: string;
  summary: string;
  status: string;
  client?: string;
  /** pipeline: Ticket Pilot itself is waiting on it · jira: asked for in a Jira comment / in the 2FA status. */
  source: "pipeline" | "jira";
  /** When the reauth was asked for. */
  since: string;
  askedBy?: string;
  connections: ReauthConnection[];
  /** Every connection logged in again. */
  reauthenticated: boolean;
  reauthAt?: string;
}

export interface FollowUpState {
  checking: boolean;
  checkedAt?: string;
  error?: string;
  reauths: ReauthItem[];
}
