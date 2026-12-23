// Test-only stub for @vercel/blob, used by the integration suites
// (tests/run-integration.mjs and tests/run-society-enquiries.mjs resolve
// @vercel/blob to this file, so the suites never touch real Blob
// storage).
//
// put() records every call (so tests can prove a refused upload never
// wrote a Blob object) and stores the body in memory; get() streams a
// stored body back the way the private-Blob download routes expect
// ({ statusCode, stream }), and returns null for an unknown pathname so
// downloads of missing objects 404. del() removes the stored body.

export const putCalls: Array<{
  pathname: string;
  access: string;
  contentType?: string;
}> = [];

const stored = new Map<string, { body: Buffer; contentType?: string }>();

export function resetPutCalls(): void {
  putCalls.length = 0;
  stored.clear();
  delCalls.length = 0;
}

export async function put(
  pathname: string,
  body: unknown,
  options?: {
    access?: string;
    contentType?: string;
    addRandomSuffix?: boolean;
  },
): Promise<{ url: string; pathname: string }> {
  putCalls.push({
    pathname,
    access: options?.access ?? "public",
    contentType: options?.contentType,
  });
  const buffer = Buffer.isBuffer(body)
    ? Buffer.from(body)
    : Buffer.from(String(body ?? ""));
  stored.set(pathname, { body: buffer, contentType: options?.contentType });
  return { url: `blob://test/${pathname}`, pathname };
}

export async function get(
  pathname: string,
  _options?: { access?: string },
): Promise<{
  statusCode: number;
  stream: ReadableStream<Uint8Array>;
  blob: { contentType?: string; size: number };
} | null> {
  const entry = stored.get(pathname);
  if (!entry) return null;
  const body = entry.body;
  return {
    statusCode: 200,
    stream: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(body));
        controller.close();
      },
    }),
    blob: { contentType: entry.contentType, size: body.length },
  };
}

export const delCalls: string[] = [];

export async function del(pathname: string): Promise<void> {
  delCalls.push(pathname);
  stored.delete(pathname);
}
