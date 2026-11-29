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
