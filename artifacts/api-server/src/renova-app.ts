import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
  type Response,
} from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { pinoHttp } from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { registrationTestTokenSetInProduction } from "./routes/auth";
import { clientErrorMessage } from "./lib/http-error";

const app: Express = express();

// Prompt J Run 3 (B2) — the registration test token is confirmed present
// in Production. The bypass itself now refuses production (see
// hasRegistrationTestAccess), but that code guard alone is not enough
// while the token stays set: warn at startup so the unset/rotation step
// in Vercel is not forgotten. Never log the token value.
if (registrationTestTokenSetInProduction()) {
  logger.warn(
    "RENOVA_REGISTRATION_TEST_TOKEN is set in a production environment. " +
      "The registration test bypass refuses production, but the token must " +
      "still be unset or rotated in Vercel.",
  );
}

// Prompt H, Task 9.2: security headers on every /api response. The API
// serves JSON only, so the CSP is restrictive (nothing may load or frame
// it). HSTS is set here; browsers ignore it over plain http (local dev),
// and it is enforced on the https production host.
function applySecurityHeaders(res: Response): void {
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), usb=()",
  );
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'",
  );
  res.setHeader("Cache-Control", "no-store");
}

const securityHeaders: RequestHandler = (_req, res, next) => {
  applySecurityHeaders(res);
  next();
};

app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// Prompt H, Task 9.1: CORS is allow-list only, evaluated per request so
// the list can be tested and changed without a restart. Only the origins
// in CORS_ORIGINS may call the API with credentials; there is no `*` with
// credentials and no reflected Origin — an unlisted origin gets no
// Access-Control-Allow-Origin header at all, and with CORS_ORIGINS empty
// nothing is allowed (fail-closed). The production value of CORS_ORIGINS
// lives in Vercel env vars and is NOT visible from code (CAN'T TELL): it
// must list https://nirmaq.in and only the Vercel preview origins the
// team actually uses, if any.
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, false);
      return callback(
        null,
        (process.env.CORS_ORIGINS ?? "")
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
          .includes(origin),
      );
    },
    credentials: true,
  }),
);
app.use(cookieParser());
// Prompt J Run 3 (headers on parser errors) — the security headers are
// mounted BEFORE the body parsers. When a parser fails (400 malformed
// JSON, 413 oversized body), Express calls next(err) and skips every
// non-error middleware mounted after the parsers, so those error
// responses previously carried no HSTS/nosniff/framing/CSP/no-store.
// Mounted here, the headers are already set before parsing runs. The
// error handler below also applies them, so a parser error on any path
// still carries them.
app.use("/api", securityHeaders);
app.use(
  "/api/billing/webhook",
  express.raw({ type: "application/json", limit: "256kb" }),
);
app.use(express.json({ limit: "256kb", strict: true }));
app.use(
  express.urlencoded({ extended: true, limit: "256kb", parameterLimit: 100 }),
);

app.use("/api", router);

const notFound: RequestHandler = (req, res) => {
  res.status(404).json({ error: "Not found", path: req.path });
};

const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  if (res.headersSent) return;
  const rawStatus = typeof error?.status === "number" ? error.status : 500;
  const status = Math.min(599, Math.max(400, Math.trunc(rawStatus)));
  const isValidationError = error?.name === "ZodError";
  const isConfigurationUnavailable =
    error?.code === "EMAIL_DELIVERY_UNAVAILABLE" ||
    error?.code === "EMAIL_DELIVERY_FAILED" ||
    error?.code === "AUTH_TOKEN_SECRET_UNAVAILABLE";
  const responseStatus = isValidationError ? 400 : status;

  if (responseStatus >= 500) {
    req.log?.error(
      {
        statusCode: responseStatus,
        errName: error?.name,
        errCode: error?.code,
        method: req.method,
        path: req.path,
        reqId: req.id,
      },
      "API request failed; sensitive details withheld",
    );
  }

  // Prompt J Run 3 (headers on parser errors) — belt and braces with the
  // reorder above: a parser error reaches this handler without passing
  // any non-error middleware, so apply the headers here too (setHeader
  // replaces, so a response that already has them is unchanged).
  applySecurityHeaders(res);
  // 429s carry an honest Retry-After: the limiter computes seconds to
  // its window rollover; other 429s default to a minute.
  if (responseStatus === 429) {
    const retryAfter =
      typeof error?.retryAfterSeconds === "number" &&
      Number.isFinite(error.retryAfterSeconds)
        ? Math.min(86400, Math.max(1, Math.trunc(error.retryAfterSeconds)))
        : 60;
    res.setHeader("Retry-After", String(retryAfter));
  }

  res.status(responseStatus).json({
    error: isValidationError
      ? "Validation failed"
      : isConfigurationUnavailable
        ? "Account email verification is not configured yet"
        : responseStatus === 413
          ? "Request body is too large"
          : responseStatus === 503 &&
              error?.message === "DATABASE_URL is not configured"
            ? "Database is not configured"
            : responseStatus >= 500
              ? "Internal server error"
              : error instanceof SyntaxError
                ? "Invalid request body"
                : // Allowlist (lib/http-error.ts): only crafted
                  // client-facing messages are shown; a raw library
                  // message under a <500 status never leaks.
                  clientErrorMessage(error, responseStatus),
    ...(req.id ? { requestId: req.id } : {}),
    ...(isValidationError && Array.isArray(error?.issues)
      ? {
          issues: error.issues
            .slice(0, 20)
            .map((issue: { path?: unknown[]; message?: string }) => ({
              field: issue.path?.join("."),
              message: issue.message,
            })),
        }
      : {}),
  });
};

app.use(notFound);
app.use(errorHandler);

export default app;
