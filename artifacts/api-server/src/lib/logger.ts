import pino from "pino";

const isProduction = process.env.NODE_ENV === "production";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  // Defence in depth: request bodies are not logged today, but if body
  // logging is ever enabled these credential fields must never reach logs.
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "req.headers['x-privacy-status-token']",
    "req.headers['x-renova-cron-secret']",
    "res.headers['set-cookie']",
    "req.body.password",
    "req.body.currentPassword",
    "req.body.newPassword",
    "req.body.otp",
    "req.body.code",
    "req.body.token",
    "req.body.verificationToken",
    "password",
    "otp",
    "token",
  ],
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }),
});
