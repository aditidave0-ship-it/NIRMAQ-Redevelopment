import type { NextFunction, Request, Response } from "express";

// In-process concurrency cap for document-upload parsing, shared by the
// feasibility and society-enquiry upload routes: at most this many
// 10 MB bodies are buffered at once per instance. (Serverless runs
// several instances, so this bounds per-instance memory, not global
// throughput — the per-request quotas are the global bound.)
export const MAX_CONCURRENT_DOCUMENT_UPLOADS = 4;
let activeDocumentUploads = 0;

export function tryAcquireDocumentUploadSlot(): boolean {
  if (activeDocumentUploads >= MAX_CONCURRENT_DOCUMENT_UPLOADS) return false;
  activeDocumentUploads += 1;
  return true;
}

export function releaseDocumentUploadSlot(): void {
  activeDocumentUploads = Math.max(0, activeDocumentUploads - 1);
}

export function documentUploadConcurrencyGuard(
  _request: Request,
  response: Response,
  next: NextFunction,
) {
  if (!tryAcquireDocumentUploadSlot()) {
    response.setHeader("Retry-After", "5");
    return response
      .status(429)
      .json({ error: "Too many requests. Please try again later." });
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseDocumentUploadSlot();
  };
  response.once("finish", release);
  response.once("close", release);
  return next();
}
