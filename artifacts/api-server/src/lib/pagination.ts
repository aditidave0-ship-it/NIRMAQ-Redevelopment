import { z } from "@workspace/api-zod";

// Prompt J Run 2 follow-up, Task 9 (B8): unbounded list endpoints.
// Shared offset pagination for list endpoints. The server-side cap is 100
// rows per page (the admin pattern is 250 rows; public lists use 100).
// Clients pass ?limit= (1-100, default 100) and ?offset= (>=0, default 0).
// A limit above 100 is clamped by validation (400); an offset beyond the
// end of the list simply returns an empty page. Every list endpoint must
// apply .limit(pagination.limit).offset(pagination.offset) so no endpoint
// ever returns an unbounded payload.
export const LIST_PAGE_LIMIT_MAX = 100;
export const LIST_PAGE_LIMIT_DEFAULT = 100;

export const listPaginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(LIST_PAGE_LIMIT_MAX).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export type ListPagination = { limit: number; offset: number };

export function parseListPagination(query: unknown): ListPagination {
  const parsed = listPaginationQuery.parse(query ?? {});
  return {
    limit: parsed.limit ?? LIST_PAGE_LIMIT_DEFAULT,
    offset: parsed.offset ?? 0,
  };
}

// Admin queues (enquiries, privacy requests) historically returned the
// newest 250 rows with no way to reach older ones. Same offset pattern,
// admin-sized cap: ?limit= (1-250, default 250) and ?offset= (>=0).
export const ADMIN_PAGE_LIMIT_MAX = 250;
export const ADMIN_PAGE_LIMIT_DEFAULT = 250;

export const adminListPaginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(ADMIN_PAGE_LIMIT_MAX).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export function parseAdminListPagination(query: unknown): ListPagination {
  const parsed = adminListPaginationQuery.parse(query ?? {});
  return {
    limit: parsed.limit ?? ADMIN_PAGE_LIMIT_DEFAULT,
    offset: parsed.offset ?? 0,
  };
}
