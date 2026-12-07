import http from "node:http";
import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { toBatchResponse } from "../../src/dto/batch.dto";
import { createAccessToken } from "../../src/auth";
import { config } from "../../src/config";
import { JobStatus } from "../../src/generated/prisma/client";
import * as batchService from "../../src/services/batch.service";

describe("Batch response slimming and HTTP compression", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("toBatchResponse omits tracks and detections while keeping counts, video, and tracksKey without mutating input", () => {
    const originalSummary = {
      counts: { faces: 3, plates: 1, redacted: 4 },
      video: { durationMs: 5000, fps: 30, width: 1280, height: 720 },
      tracksKey: "batch-1/job-1/tracks.json.gz",
      tracks: [{ trackId: 1, label: "face", redacted: true }],
      detections: [{ label: "face", confidence: 0.9, box: [10, 20, 30, 40], redacted: true }],
    };

    const jobRow = {
      id: "11111111-1111-4111-8111-111111111111",
      batchId: "22222222-2222-4222-8222-222222222222",
      originalFilename: "clip.mp4",
      inputKey: "batch-1/job-1/input.mp4",
      outputKey: "batch-1/job-1/result.mp4",
      inputBytes: 1024,
      status: JobStatus.COMPLETED,
      progress: 100,
      stage: "DONE",
      resultSummary: originalSummary,
      error: null,
      replacesJobId: null,
      reviewedAt: null,
      reviewedTrackIds: [],
      whitelistRefs: [],
      attempts: 1,
      createdAt: new Date("2026-11-09T09:00:00Z"),
      updatedAt: new Date("2026-11-09T09:01:00Z"),
    };

    const nullSummaryJob = {
      ...jobRow,
      id: "33333333-3333-4333-8333-333333333333",
      originalFilename: "empty.jpg",
      resultSummary: null,
    };

    const batchRow = {
      id: "22222222-2222-4222-8222-222222222222",
      userId: "44444444-4444-4444-8444-444444444444",
      name: "Test Batch",
      config: { style: "blur", strength: 15 },
      whitelistKeys: [],
      whitelistDeletedAt: null,
      startedAt: new Date("2026-11-09T09:00:00Z"),
      createdAt: new Date("2026-11-09T09:00:00Z"),
      updatedAt: new Date("2026-11-09T09:01:00Z"),
    };

    const dto = toBatchResponse(batchRow as never, [jobRow as never, nullSummaryJob as never]);

    expect(dto.jobs[0].resultSummary).toEqual({
      counts: { faces: 3, plates: 1, redacted: 4 },
      video: { durationMs: 5000, fps: 30, width: 1280, height: 720 },
      tracksKey: "batch-1/job-1/tracks.json.gz",
    });
    expect(dto.jobs[0].resultSummary).not.toHaveProperty("tracks");
    expect(dto.jobs[0].resultSummary).not.toHaveProperty("detections");
    expect(dto.jobs[1].resultSummary).toBeNull();

    // Input Prisma row must not be mutated
    expect(originalSummary.tracks).toHaveLength(1);
    expect(originalSummary.detections).toHaveLength(1);
  });

  it("createApp gzips a compressible JSON response over 1 KB when the client accepts gzip", async () => {
    const batchId = "22222222-2222-4222-8222-222222222222";
    const largeName = "A".repeat(1500);
    vi.spyOn(batchService, "getBatchById").mockResolvedValue({
      id: batchId,
      name: largeName,
      status: "COMPLETED",
      config: { style: "blur", strength: 15, padding: 0.1, targets: ["face"], format: "preserve", quality: 90 },
      whitelistKeys: [],
      whitelistDeletedAt: null,
      startedAt: "2026-11-09T09:00:00.000Z",
      createdAt: "2026-11-09T09:00:00.000Z",
      jobs: [],
    } as never);

    config.JWT_SECRET = "test-secret-with-at-least-32-characters";
    const token = createAccessToken({ id: "user-1", email: "user@example.com" });
    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const response = await new Promise<{
        statusCode: number | undefined;
        encoding: string | undefined;
        body: string;
      }>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port,
            path: `/api/batches/${batchId}`,
            method: "GET",
            headers: {
              Authorization: `Bearer ${token}`,
              "Accept-Encoding": "gzip",
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => {
              const raw = Buffer.concat(chunks);
              const decoded =
                res.headers["content-encoding"] === "gzip"
                  ? zlib.gunzipSync(raw).toString("utf8")
                  : raw.toString("utf8");
              resolve({
                statusCode: res.statusCode,
                encoding: res.headers["content-encoding"],
                body: decoded,
              });
            });
          },
        );
        req.on("error", reject);
        req.end();
      });

      expect(response.statusCode).toBe(200);
      expect(response.encoding).toBe("gzip");
      expect(JSON.parse(response.body).batch.name).toBe(largeName);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
