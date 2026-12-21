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

// Offset is capped too: an unbounded offset is a cheap way to make the
// database scan-and-discard an arbitrary number of rows. One million is
// far beyond any queue this product will page through; beyond it the
// caller is not paging, it is probing. Values must be plain digit
// strings (or integers, when an admin query schema already parsed them)
// — z.coerce would happily turn "" into 0, "1e2" into 100 and true
// into 1, none of which a real client sends.
export const LIST_OFFSET_MAX = 1_000_000;

const pageValue = (max: number) =>
  z
    .union([z.string().regex(/^\d{1,7}$/), z.number().int().min(0).max(max)])
    .transform((value) => Number(value))
    .pipe(z.number().int().min(0).max(max));

// Reused by the admin queue query schemas, which carry their own
// filter fields alongside limit/offset.
export const paginationLimit = (max: number) =>
  pageValue(max).pipe(z.number().int().min(1).max(max)).optional();
export const paginationOffset = pageValue(LIST_OFFSET_MAX).optional();

export const listPaginationQuery = z
  .object({
    limit: paginationLimit(LIST_PAGE_LIMIT_MAX),
    offset: paginationOffset,
  })
  .strict();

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

export const adminListPaginationQuery = z
  .object({
    limit: paginationLimit(ADMIN_PAGE_LIMIT_MAX),
    offset: paginationOffset,
  })
  .strict();

export function parseAdminListPagination(query: unknown): ListPagination {
  const parsed = adminListPaginationQuery.parse(query ?? {});
  return {
    limit: parsed.limit ?? ADMIN_PAGE_LIMIT_DEFAULT,
    offset: parsed.offset ?? 0,
  };
}
