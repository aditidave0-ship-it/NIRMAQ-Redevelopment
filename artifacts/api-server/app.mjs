// Vercel detects Express from this entrypoint. Mount the bundled application
// produced by the build instead of loading unbundled TypeScript modules.
import express from "express";
import renovaApp from "./dist/app.mjs";

const app = express();
// The inner app disables this too, but the outer Vercel entrypoint is
// what stamps the live header, so disable it here as well.
app.disable("x-powered-by");
app.use(renovaApp);

export default app;
