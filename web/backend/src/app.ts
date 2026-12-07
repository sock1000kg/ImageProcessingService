/**
 * Express application factory configuring middleware, routes, and SPA fallback.
 */
import compression from "compression";
import express, { Express } from "express";
import path from "node:path";
import { errorMiddleware, notFound } from "./errors";
import { batchesRouter } from "./routes/batches.routes";
import { jobsRouter } from "./routes/jobs.routes";
import { systemRouter } from "./routes/system.routes";
import { authRouter } from "./routes/auth.routes";
import { faceListsRouter } from "./routes/face-lists.routes";
import { uploadsRouter } from "./routes/uploads.routes";
import { limitsRouter } from "./routes/limits.routes";

/**
 * Creates and configures the Express application with JSON parsing, API routes, and static frontend assets.
 */
export function createApp(): Express {
  const app = express();

  app.use(compression());
  app.use(express.json());

  app.use("/api/auth", authRouter);
  app.use("/api/uploads", uploadsRouter);
  app.use("/api/limits", limitsRouter);
  app.use(systemRouter);
  app.use("/api/face-lists", faceListsRouter);
  app.use("/api/batches", batchesRouter);
  app.use("/api/jobs", jobsRouter);

  // Unknown /api/* routes -> 404 NOT_FOUND ErrorDTO
  app.all("/api/*", (_req, _res, next) => {
    next(notFound("Not found", "NOT_FOUND"));
  });

  const frontendPath = path.resolve(process.cwd(), "frontend", "dist");
  app.use(express.static(frontendPath));
  app.get("*", (_req, res, next) => {
    res.sendFile(path.join(frontendPath, "index.html"), (error) => {
      if (error) next(error);
    });
  });

  app.use(errorMiddleware);

  return app;
}
