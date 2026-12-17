import { Router } from "express";
import { config, getPublicDemoCredentials } from "../config";

export const limitsRouter = Router();

/**
 * GET /api/limits
 * Response: 200 { imageUploadMaxBytes (photos), videoUploadMaxBytes, batchMaxFiles, demo }
 * Why: the limits are set per deployment (env), so the UI asks instead of hard-coding them and can show the real
 * value in its hint and in the message for a file that is too big. When PUBLIC_DEMO=true and DEMO_USER_PASSWORD
 * is set, `demo` exposes the public demo credentials with Cache-Control: no-cache so toggles take effect immediately.
 */
limitsRouter.get("/", (_request, response) => {
  response.setHeader("Cache-Control", "no-cache");
  response.json({
    imageUploadMaxBytes: config.IMAGE_UPLOAD_MAX_BYTES,
    videoUploadMaxBytes: config.VIDEO_UPLOAD_MAX_BYTES,
    batchMaxFiles: config.BATCH_MAX_FILES,
    demo: getPublicDemoCredentials(),
  });
});
