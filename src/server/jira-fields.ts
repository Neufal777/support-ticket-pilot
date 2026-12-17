import { project } from "./project";

/**
 * Jira custom field ids from the project profile (`jira.fields`). An empty id = the field is not used: it is left out
 * of field lists and never written. Read once at start: restart the dashboard after changing them.
 */
const field = (k: keyof ReturnType<typeof project>["jira"]["fields"]) => project().jira.fields[k] ?? "";

export const F_CONNECTION = field("connection");
export const F_BANK = field("bank");
export const F_CLIENT = field("client");
export const F_INCIDENT = field("incidentType");
export const F_INCIDENT_TYPE = F_INCIDENT;
export const F_TECH_OWNER = field("techOwner");
export const F_TECH_SUPPORT = field("techSupport");
export const F_BANK_SCA = field("bankSca");
export const F_BANK_FIELD = F_BANK;
export const F_CONNECTION_FIELD = F_CONNECTION;

/** A comma-separated `fields=` list without the unused (empty) ids. */
export const fieldList = (...ids: string[]) => ids.filter(Boolean).join(",");
