// Pure helpers for the admin enquiry queue (AdminView in LiveWorkspace).
// Kept separate from the component so the merge/label logic is unit-tested
// without rendering. No API or schema change: these shape data the existing
// /admin/enquiries endpoints already return.

export type AdminEnquiry = {
  id: string;
  reference: string;
  name: string;
  organizationName: string;
  email: string;
  phone: string;
  city: string;
  actorType: string;
  experienceYears: number | null;
  message: string;
  source: string;
  status: string;
  assignedToUserId: string | null;
  assignedToName: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

// PATCH /admin/enquiries/:id returns only the changed columns. Replacing
// the list item with that partial row wiped name/message/contact in the UI;
// always merge the patch over the existing item instead.
export function mergeEnquiryUpdate(
  item: AdminEnquiry,
  patch: Partial<AdminEnquiry>,
): AdminEnquiry {
  return { ...item, ...patch };
}

const SOURCE_LABELS: Record<string, string> = {
  WEBSITE: "Website enquiry",
  FEASIBILITY: "Feasibility enquiry",
  FEASIBILITY_PRELIMINARY: "Preliminary feasibility",
  FEASIBILITY_DETAILED: "Detailed feasibility",
};

export function enquirySourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source.replaceAll("_", " ");
}

export const ENQUIRY_SOURCE_FILTERS = [
  { value: "", label: "All sources" },
  { value: "WEBSITE", label: "Website enquiry" },
  { value: "FEASIBILITY", label: "Feasibility enquiry" },
  { value: "FEASIBILITY_PRELIMINARY", label: "Preliminary feasibility" },
  { value: "FEASIBILITY_DETAILED", label: "Detailed feasibility" },
] as const;

export type EnquiryHistoryEntry = {
  id: string;
  actorUserId: string | null;
  actorName: string | null;
  action: string;
  metadata: {
    status?: string;
    assignedToUserId?: string | null;
    note?: string;
    reference?: string;
    source?: string;
  } | null;
  createdAt: string;
};

// One readable line per audit/history entry: discussion notes first, then
// status/assignment changes, so follow-ups read as a thread.
export function enquiryHistoryLabel(entry: EnquiryHistoryEntry): string {
  const meta = entry.metadata ?? {};
  if (entry.action === "ENQUIRY_CREATED")
    return `Enquiry received (${enquirySourceLabel(meta.source ?? "WEBSITE")})`;
  const parts: string[] = [];
  if (meta.note) parts.push(`Note: ${meta.note}`);
  if (meta.status)
    parts.push(`Status → ${meta.status.replaceAll("_", " ")}`);
  if (meta.assignedToUserId !== undefined)
    parts.push(
      meta.assignedToUserId ? "Assigned to a team member" : "Unassigned",
    );
  return parts.length ? parts.join(" · ") : entry.action.replaceAll("_", " ");
}

export function buildAdminEnquiryQuery(filters: {
  status: string;
  source: string;
  search: string;
}): string {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.source) params.set("source", filters.source);
  if (filters.search.trim()) params.set("search", filters.search.trim());
  const query = params.toString();
  return query ? `?${query}` : "";
}
