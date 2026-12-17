import express from "express";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, configSchema, getPublicDemoCredentials, isDemoUserEmail } from "../../src/config";
import { changePasswordHandler } from "../../src/controllers/auth.controller";
import { prisma } from "../../src/db/prisma";
import { AppError } from "../../src/errors";
import { JobStatus } from "../../src/generated/prisma/client";
import { limitsRouter } from "../../src/routes/limits.routes";
import {
  DEMO_SEED_MANIFEST_KEY,
  DEMO_SEED_PREFIX,
  DemoServiceDeps,
  DemoSnapshotManifest,
  resetDemoAccount,
  seedDemoAccount,
  snapshotDemoFromUser,
} from "../../src/services/demo.service";
import { readDemoManifest } from "../../src/services/demo-snapshot";
import { RESULTS_BUCKET, UPLOADS_BUCKET } from "../../src/storage";

describe("Demo config & public credentials", () => {
  it("getPublicDemoCredentials returns credentials only when PUBLIC_DEMO=true and DEMO_USER_PASSWORD is set", () => {
    expect(
      getPublicDemoCredentials({
        PUBLIC_DEMO: false,
        DEMO_USER_EMAIL: "demo@redactfunnel.local",
        DEMO_USER_PASSWORD: "demo-password-123",
      }),
    ).toBeNull();

    expect(
      getPublicDemoCredentials({
        PUBLIC_DEMO: true,
        DEMO_USER_EMAIL: "demo@redactfunnel.local",
        DEMO_USER_PASSWORD: undefined,
      }),
    ).toBeNull();

    expect(
      getPublicDemoCredentials({
        PUBLIC_DEMO: true,
        DEMO_USER_EMAIL: "demo@redactfunnel.local",
        DEMO_USER_PASSWORD: "",
      }),
    ).toBeNull();

    expect(
      getPublicDemoCredentials({
        PUBLIC_DEMO: true,
        DEMO_USER_EMAIL: "demo@redactfunnel.local",
        DEMO_USER_PASSWORD: "demo-password-123",
      }),
    ).toEqual({
      email: "demo@redactfunnel.local",
      password: "demo-password-123",
    });
  });

  it("configSchema validates PUBLIC_DEMO, DEMO_USER_EMAIL, and DEMO_USER_PASSWORD", () => {
    const defaults = configSchema.parse({});
    expect(defaults.PUBLIC_DEMO).toBe(false);
    expect(defaults.DEMO_USER_EMAIL).toBe("demo@redactfunnel.local");
    expect(defaults.DEMO_USER_PASSWORD).toBeUndefined();

    const emptyStrings = configSchema.parse({
      PUBLIC_DEMO: "true",
      DEMO_USER_EMAIL: "   ",
      DEMO_USER_PASSWORD: "   ",
    });
    expect(emptyStrings.PUBLIC_DEMO).toBe(true);
    expect(emptyStrings.DEMO_USER_EMAIL).toBe("demo@redactfunnel.local");
    expect(emptyStrings.DEMO_USER_PASSWORD).toBeUndefined();

    const normalized = configSchema.parse({
      DEMO_USER_EMAIL: "  Demo@RedactFunnel.Local ",
      DEMO_USER_PASSWORD: "valid-password-123",
    });
    expect(normalized.DEMO_USER_EMAIL).toBe("demo@redactfunnel.local");
    expect(normalized.DEMO_USER_PASSWORD).toBe("valid-password-123");

    expect(() =>
      configSchema.parse({
        DEMO_USER_PASSWORD: "short",
      }),
    ).toThrow();
  });
});

describe("GET /api/limits", () => {
  const originalPublicDemo = config.PUBLIC_DEMO;
  const originalEmail = config.DEMO_USER_EMAIL;
  const originalPassword = config.DEMO_USER_PASSWORD;

  afterEach(() => {
    config.PUBLIC_DEMO = originalPublicDemo;
    config.DEMO_USER_EMAIL = originalEmail;
    config.DEMO_USER_PASSWORD = originalPassword;
  });

  it("returns Cache-Control: no-cache and includes demo field", async () => {
    config.PUBLIC_DEMO = true;
    config.DEMO_USER_EMAIL = "demo@redactfunnel.local";
    config.DEMO_USER_PASSWORD = "demo-password-123";

    const app = express();
    app.use("/api/limits", limitsRouter);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));

    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/api/limits`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-cache");
      const json = (await res.json()) as Record<string, unknown>;
      expect(json.demo).toEqual({
        email: "demo@redactfunnel.local",
        password: "demo-password-123",
      });

      config.PUBLIC_DEMO = false;
      const resOff = await fetch(`http://127.0.0.1:${port}/api/limits`);
      const jsonOff = (await resOff.json()) as Record<string, unknown>;
      expect(jsonOff.demo).toBeNull();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});

describe("changePasswordHandler demo account guard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects password changes from the demo user with 400 DEMO_ACCOUNT_RESTRICTED", async () => {
    vi.spyOn(prisma.user, "findUnique").mockResolvedValueOnce({
      id: "demo-id",
      email: "  DEMO@redactfunnel.local ",
      passwordHash: "hash",
    } as never);
    const next = vi.fn();
    await changePasswordHandler(
      {
        authUser: { id: "demo-id", email: "  DEMO@redactfunnel.local " },
        body: { currentPassword: "old-password-123", newPassword: "new-password-123" },
      } as never,
      {} as never,
      next,
    );

    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0][0] as AppError;
    expect(err).toBeInstanceOf(AppError);
    expect(err.status).toBe(400);
    expect(err.code).toBe("DEMO_ACCOUNT_RESTRICTED");
  });

  it("isDemoUserEmail compares normalized emails", () => {
    expect(isDemoUserEmail("  Demo@RedactFunnel.Local ", "demo@redactfunnel.local")).toBe(true);
    expect(isDemoUserEmail("other@redactfunnel.local", "demo@redactfunnel.local")).toBe(false);
  });
});

describe("demo.service", () => {
  function createMockStorage() {
    const existing = new Set<string>();
    const objects = new Map<string, Buffer>();
    const callOrder: string[] = [];

    return {
      existing,
      objects,
      callOrder,
      deletePrefix: vi.fn(async (bucket: string, prefix: string) => {
        callOrder.push(`deletePrefix:${bucket}:${prefix}`);
      }),
      objectExists: vi.fn(async (bucket: string, key: string) => existing.has(`${bucket}/${key}`)),
      copyObject: vi.fn(async (bucket: string, sourceKey: string, destKey: string) => {
        if (!existing.has(`${bucket}/${sourceKey}`)) {
          throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
        }
        existing.add(`${bucket}/${destKey}`);
      }),
      putObject: vi.fn(async (bucket: string, key: string, body: Buffer | Uint8Array | string) => {
        callOrder.push(`putObject:${bucket}:${key}`);
        const buf = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body);
        objects.set(`${bucket}/${key}`, buf);
        existing.add(`${bucket}/${key}`);
      }),
      getObjectStream: vi.fn(async (bucket: string, key: string) => {
        const buf = objects.get(`${bucket}/${key}`);
        if (!buf) return null;
        return { stream: Readable.from([buf]) };
      }),
      abortMultipartUpload: vi.fn(async () => {}),
      deleteObject: vi.fn(async () => {}),
    };
  }

  let uuidCounter = 0;
  beforeEach(() => {
    uuidCounter = 0;
  });

  function nextUuid() {
    uuidCounter += 1;
    return `00000000-0000-4000-8000-${String(uuidCounter).padStart(12, "0")}`;
  }

  it("readDemoManifest validates manifest with Zod and rejects malformed or wrong-version manifests", async () => {
    const storage = createMockStorage();
    expect(await readDemoManifest(storage as never)).toBeNull();

    await storage.putObject(UPLOADS_BUCKET, DEMO_SEED_MANIFEST_KEY, "{not-json");
    await expect(readDemoManifest(storage as never)).rejects.toThrow();

    await storage.putObject(
      UPLOADS_BUCKET,
      DEMO_SEED_MANIFEST_KEY,
      JSON.stringify({
        version: 2,
        snapshotId: "snap-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        faceLists: [],
        batches: [],
      }),
    );
    await expect(readDemoManifest(storage as never)).rejects.toThrow();
  });

  it("snapshotDemoFromUser writes versioned prefix, skips objectExists, remaps whitelistRefs, and cleans up old snapshot after manifest write", async () => {
    const storage = createMockStorage();
    const previousManifest: DemoSnapshotManifest = {
      version: 1,
      snapshotId: "prev-snap-id",
      createdAt: "2026-01-01T00:00:00.000Z",
      faceLists: [],
      batches: [],
    };
    await storage.putObject(UPLOADS_BUCKET, DEMO_SEED_MANIFEST_KEY, JSON.stringify(previousManifest));
    storage.callOrder.length = 0;

    storage.existing.add(`${UPLOADS_BUCKET}/lists/src-user/list-1/alice.jpg`);
    // Note: batch-1/whitelist/missing.jpg is intentionally NOT in storage.existing!
    storage.existing.add(`${UPLOADS_BUCKET}/batch-1/whitelist/bob.jpg`);
    storage.existing.add(`${UPLOADS_BUCKET}/batch-1/job-1/photo.jpg`);
    storage.existing.add(`${RESULTS_BUCKET}/batch-1/job-1/result.jpg`);
    storage.existing.add(`${UPLOADS_BUCKET}/batch-1/job-2/photo2.jpg`);
    storage.existing.add(`${RESULTS_BUCKET}/batch-1/job-2/result2.jpg`);

    const sourceUser = { id: "src-user", email: "admin@example.com" };
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    const updatedAt = new Date("2026-01-01T00:01:00.000Z");

    const prismaMock = {
      user: {
        findUnique: vi.fn(async () => sourceUser),
      },
      faceList: {
        findMany: vi.fn(async () => [
          {
            id: "list-1",
            userId: "src-user",
            name: "Team",
            keys: ["lists/src-user/list-1/alice.jpg"],
            faceNames: { "lists/src-user/list-1/alice.jpg": "Alice" },
            createdAt,
          },
        ]),
      },
      batch: {
        findMany: vi.fn(async () => [
          {
            id: "batch-1",
            userId: "src-user",
            name: "Demo Batch",
            config: { style: "blur" },
            whitelistKeys: [
              "lists/src-user/list-1/alice.jpg",
              "batch-1/whitelist/missing.jpg",
              "batch-1/whitelist/bob.jpg",
            ],
            whitelistNames: {
              "lists/src-user/list-1/alice.jpg": "Alice",
              "batch-1/whitelist/missing.jpg": "Missing",
              "batch-1/whitelist/bob.jpg": "Bob",
            },
            whitelistDeletedAt: null,
            startedAt: createdAt,
            createdAt,
            jobs: [
              {
                id: "job-1",
                batchId: "batch-1",
                originalFilename: "photo.jpg",
                inputKey: "batch-1/job-1/photo.jpg",
                outputKey: "batch-1/job-1/result.jpg",
                inputBytes: 1234,
                resultBytes: 1200,
                status: JobStatus.COMPLETED,
                progress: 100,
                stage: null,
                resultSummary: { facesBlurred: 2 },
                error: null,
                whitelistRefs: [0, 1, 2],
                replacesJobId: null,
                reviewedAt: updatedAt,
                reviewedTrackIds: [],
                createdAt,
                updatedAt,
              },
              {
                id: "job-2",
                batchId: "batch-1",
                originalFilename: "photo.jpg",
                inputKey: "batch-1/job-2/photo2.jpg",
                outputKey: "batch-1/job-2/result2.jpg",
                inputBytes: 1234,
                resultBytes: 1250,
                status: JobStatus.COMPLETED,
                progress: 100,
                stage: null,
                resultSummary: { facesBlurred: 1 },
                error: null,
                whitelistRefs: [],
                replacesJobId: "job-1",
                reviewedAt: null,
                reviewedTrackIds: [1],
                createdAt,
                updatedAt,
              },
            ],
          },
        ]),
      },
    };

    const summary = await snapshotDemoFromUser(
      { email: "Admin@Example.com" },
      {
        prisma: prismaMock as never,
        storage: storage as never,
        config: { DEMO_USER_EMAIL: "demo@redactfunnel.local" },
        randomUUID: () => "snap-new-1",
      },
    );

    expect(summary).toEqual({
      faceLists: 1,
      batches: 1,
      jobs: 2,
      objectsCopied: 6,
    });
    expect(storage.objectExists).not.toHaveBeenCalled();

    // Manifest written BEFORE previous snapshot prefix is deleted.
    expect(storage.callOrder).toEqual([
      `putObject:${UPLOADS_BUCKET}:${DEMO_SEED_MANIFEST_KEY}`,
      `deletePrefix:${UPLOADS_BUCKET}:${DEMO_SEED_PREFIX}prev-snap-id/`,
      `deletePrefix:${RESULTS_BUCKET}:${DEMO_SEED_PREFIX}prev-snap-id/`,
    ]);

    const manifestBuf = storage.objects.get(`${UPLOADS_BUCKET}/${DEMO_SEED_MANIFEST_KEY}`);
    expect(manifestBuf).toBeDefined();
    const manifest = JSON.parse(manifestBuf!.toString("utf8")) as DemoSnapshotManifest;
    expect(manifest.version).toBe(1);
    expect(manifest.snapshotId).toBe("snap-new-1");
    expect(manifest.faceLists[0].keys).toEqual(["demo-seed/snap-new-1/lists/list-1/alice.jpg"]);
    expect(manifest.faceLists[0].faceNames).toEqual({ "demo-seed/snap-new-1/lists/list-1/alice.jpg": "Alice" });
    expect(manifest.batches[0].whitelistKeys).toEqual([
      "demo-seed/snap-new-1/lists/list-1/alice.jpg",
      "demo-seed/snap-new-1/batches/batch-1/whitelist/bob.jpg",
    ]);
    expect(manifest.batches[0].whitelistNames).toEqual({
      "demo-seed/snap-new-1/lists/list-1/alice.jpg": "Alice",
      "demo-seed/snap-new-1/batches/batch-1/whitelist/bob.jpg": "Bob",
    });
    // Index 1 (missing.jpg) was dropped, so old index 2 (bob.jpg) remapped to 1.
    expect(manifest.batches[0].jobs[0].whitelistRefs).toEqual([0, 1]);
    expect(manifest.batches[0].jobs[1].replacesSourceJobId).toBe("job-1");
  });

  it("seedDemoAccount is idempotent, handles missing manifest strict/non-strict, and restores manifest with remapped IDs", async () => {
    const storage = createMockStorage();
    const logs: string[] = [];
    const demoUser = { id: "demo-user-id", email: "demo@redactfunnel.local", passwordHash: "hash" };

    // 1. Idempotent when already seeded
    const txFaceListCreateMany = vi.fn();
    const txBatchCreate = vi.fn();
    const txJobCreateMany = vi.fn();
    const prismaSeeded = {
      user: { findUnique: vi.fn(async () => demoUser), create: vi.fn() },
      batch: { count: vi.fn(async () => 1) },
      faceList: { count: vi.fn(async () => 0) },
      $transaction: vi.fn(async (cb: (tx: unknown) => Promise<void>) =>
        cb({
          faceList: { createMany: txFaceListCreateMany },
          batch: { create: txBatchCreate },
          job: { createMany: txJobCreateMany },
        }),
      ),
    };

    await seedDemoAccount(
      { strict: true },
      {
        prisma: prismaSeeded as never,
        storage: storage as never,
        config: { DEMO_USER_EMAIL: "demo@redactfunnel.local", DEMO_USER_PASSWORD: "password123" },
        log: (m) => logs.push(m),
      },
    );
    expect(logs).toContain("Demo account already seeded");
    expect(storage.getObjectStream).not.toHaveBeenCalled();

    // 2. Missing manifest: non-strict skips, strict throws
    const prismaEmpty = {
      ...prismaSeeded,
      batch: { count: vi.fn(async () => 0) },
      faceList: { count: vi.fn(async () => 0) },
    };

    await expect(
      seedDemoAccount(
        { strict: false },
        {
          prisma: prismaEmpty as never,
          storage: storage as never,
          config: { DEMO_USER_EMAIL: "demo@redactfunnel.local", DEMO_USER_PASSWORD: "password123" },
          log: (m) => logs.push(m),
        },
      ),
    ).resolves.toBeUndefined();

    await expect(
      seedDemoAccount(
        { strict: true },
        {
          prisma: prismaEmpty as never,
          storage: storage as never,
          config: { DEMO_USER_EMAIL: "demo@redactfunnel.local", DEMO_USER_PASSWORD: "password123" },
          log: (m) => logs.push(m),
        },
      ),
    ).rejects.toThrow("Demo snapshot manifest not found at uploads/demo-seed/manifest.json");

    // 3. Restores manifest with remapped UUIDs, whitelistKeys, whitelistNames, and replacesJobId
    const manifest: DemoSnapshotManifest = {
      version: 1,
      snapshotId: "snap-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      faceLists: [
        {
          sourceListId: "list-1",
          name: "Team",
          keys: ["demo-seed/snap-1/lists/list-1/alice.jpg"],
          faceNames: { "demo-seed/snap-1/lists/list-1/alice.jpg": "Alice" },
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      batches: [
        {
          sourceBatchId: "batch-1",
          name: "Demo Batch",
          config: { style: "blur" },
          whitelistKeys: [
            "demo-seed/snap-1/lists/list-1/alice.jpg",
            "demo-seed/snap-1/batches/batch-1/whitelist/bob.jpg",
          ],
          whitelistNames: {
            "demo-seed/snap-1/lists/list-1/alice.jpg": "Alice",
            "demo-seed/snap-1/batches/batch-1/whitelist/bob.jpg": "Bob",
          },
          whitelistDeletedAt: null,
          startedAt: "2026-01-01T00:00:00.000Z",
          createdAt: "2026-01-01T00:00:00.000Z",
          jobs: [
            {
              sourceJobId: "job-1",
              originalFilename: "photo.jpg",
              inputSnapshotKey: "demo-seed/snap-1/batches/batch-1/job-1/photo.jpg",
              outputSnapshotKey: "demo-seed/snap-1/batches/batch-1/job-1/result.jpg",
              inputFilename: "photo.jpg",
              outputFilename: "result.jpg",
              inputBytes: 100,
              resultBytes: 90,
              status: JobStatus.COMPLETED,
              progress: 100,
              stage: null,
              resultSummary: null,
              error: null,
              whitelistRefs: [0],
              replacesSourceJobId: null,
              reviewedAt: null,
              reviewedTrackIds: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
            {
              sourceJobId: "job-2",
              originalFilename: "photo.jpg",
              inputSnapshotKey: "demo-seed/snap-1/batches/batch-1/job-2/photo2.jpg",
              outputSnapshotKey: "demo-seed/snap-1/batches/batch-1/job-2/result2.jpg",
              inputFilename: "photo2.jpg",
              outputFilename: "result2.jpg",
              inputBytes: 100,
              resultBytes: 95,
              status: JobStatus.COMPLETED,
              progress: 100,
              stage: null,
              resultSummary: { facesBlurred: 1 },
              error: null,
              whitelistRefs: [],
              replacesSourceJobId: "job-1",
              reviewedAt: null,
              reviewedTrackIds: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      ],
    };
    storage.existing.add(`${UPLOADS_BUCKET}/demo-seed/snap-1/lists/list-1/alice.jpg`);
    storage.existing.add(`${UPLOADS_BUCKET}/demo-seed/snap-1/batches/batch-1/whitelist/bob.jpg`);
    storage.existing.add(`${UPLOADS_BUCKET}/demo-seed/snap-1/batches/batch-1/job-1/photo.jpg`);
    storage.existing.add(`${RESULTS_BUCKET}/demo-seed/snap-1/batches/batch-1/job-1/result.jpg`);
    storage.existing.add(`${UPLOADS_BUCKET}/demo-seed/snap-1/batches/batch-1/job-2/photo2.jpg`);
    storage.existing.add(`${RESULTS_BUCKET}/demo-seed/snap-1/batches/batch-1/job-2/result2.jpg`);
    await storage.putObject(UPLOADS_BUCKET, DEMO_SEED_MANIFEST_KEY, JSON.stringify(manifest));

    await seedDemoAccount(
      { strict: true },
      {
        prisma: prismaEmpty as never,
        storage: storage as never,
        config: { DEMO_USER_EMAIL: "demo@redactfunnel.local", DEMO_USER_PASSWORD: "password123" },
        randomUUID: nextUuid,
        log: (m) => logs.push(m),
      },
    );

    expect(txFaceListCreateMany).toHaveBeenCalledTimes(1);
    const createdLists = txFaceListCreateMany.mock.calls[0][0].data;
    expect(createdLists).toHaveLength(1);
    expect(createdLists[0].id).toBe("00000000-0000-4000-8000-000000000001");
    expect(createdLists[0].keys).toEqual(["lists/demo-user-id/00000000-0000-4000-8000-000000000001/alice.jpg"]);

    expect(txBatchCreate).toHaveBeenCalledTimes(1);
    const createdBatch = txBatchCreate.mock.calls[0][0].data;
    expect(createdBatch.id).toBe("00000000-0000-4000-8000-000000000002");
    expect(createdBatch.whitelistKeys).toEqual([
      "lists/demo-user-id/00000000-0000-4000-8000-000000000001/alice.jpg",
      "00000000-0000-4000-8000-000000000002/whitelist/bob.jpg",
    ]);
    expect(createdBatch.whitelistNames).toEqual({
      "lists/demo-user-id/00000000-0000-4000-8000-000000000001/alice.jpg": "Alice",
      "00000000-0000-4000-8000-000000000002/whitelist/bob.jpg": "Bob",
    });

    expect(txJobCreateMany).toHaveBeenCalledTimes(1);
    const createdJobs = txJobCreateMany.mock.calls[0][0].data;
    expect(createdJobs).toHaveLength(2);
    expect(createdJobs[0].id).toBe("00000000-0000-4000-8000-000000000003");
    expect(createdJobs[1].id).toBe("00000000-0000-4000-8000-000000000004");
    expect(createdJobs[1].replacesJobId).toBe("00000000-0000-4000-8000-000000000003");
  });

  it("resetDemoAccount fails cleanly in strict mode without wiping MinIO or DB when manifest is missing or invalid", async () => {
    const storage = createMockStorage();
    const prismaMock = {
      user: { findUnique: vi.fn() },
      $transaction: vi.fn(),
    };
    const deps: DemoServiceDeps = {
      prisma: prismaMock as never,
      storage: storage as never,
      config: { DEMO_USER_EMAIL: "demo@redactfunnel.local", DEMO_USER_PASSWORD: "new-password-123" },
      log: vi.fn(),
    };

    await expect(resetDemoAccount({ strict: true }, deps)).rejects.toThrow(
      "Demo snapshot manifest not found at uploads/demo-seed/manifest.json",
    );
    expect(storage.deletePrefix).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();

    await storage.putObject(UPLOADS_BUCKET, DEMO_SEED_MANIFEST_KEY, "{invalid-json");
    await expect(resetDemoAccount({ strict: true }, deps)).rejects.toThrow();
    expect(storage.deletePrefix).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("resetDemoAccount aborts active uploads, deletes MinIO prefixes concurrently, wipes DB rows, and re-seeds without re-reading manifest", async () => {
    const storage = createMockStorage();
    const manifest: DemoSnapshotManifest = {
      version: 1,
      snapshotId: "snap-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      faceLists: [],
      batches: [],
    };
    await storage.putObject(UPLOADS_BUCKET, DEMO_SEED_MANIFEST_KEY, JSON.stringify(manifest));

    const demoUser = { id: "demo-user-id", email: "demo@redactfunnel.local", passwordHash: "old-hash" };
    const deletedModels: string[] = [];
    const updatedUsers: Array<{ id: string; passwordHash: string }> = [];

    const prismaMock = {
      user: {
        findUnique: vi.fn(async () => demoUser),
      },
      uploadSession: {
        findMany: vi.fn(async () => [{ id: "sess-1", objectKey: "old-batch/up.mp4", uploadId: "up-1" }]),
      },
      batch: {
        findMany: vi.fn(async () => [{ id: "old-batch-1" }]),
        count: vi.fn(async () => 0),
      },
      faceList: {
        count: vi.fn(async () => 0),
      },
      $transaction: vi.fn(async (cb: (tx: unknown) => Promise<void>) =>
        cb({
          uploadSession: {
            deleteMany: vi.fn(async () => {
              deletedModels.push("uploadSession");
            }),
          },
          batch: {
            deleteMany: vi.fn(async () => {
              deletedModels.push("batch");
            }),
          },
          faceList: {
            deleteMany: vi.fn(async () => {
              deletedModels.push("faceList");
            }),
          },
          refreshToken: {
            deleteMany: vi.fn(async () => {
              deletedModels.push("refreshToken");
            }),
          },
          user: {
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: { passwordHash: string } }) => {
              updatedUsers.push({ id: where.id, passwordHash: data.passwordHash });
            }),
          },
        }),
      ),
    };

    const deps: DemoServiceDeps = {
      prisma: prismaMock as never,
      storage: storage as never,
      config: { DEMO_USER_EMAIL: "demo@redactfunnel.local", DEMO_USER_PASSWORD: "new-password-123" },
      hashPassword: vi.fn(async (pw: string) => `hashed:${pw}`),
      log: vi.fn(),
    };

    await resetDemoAccount({ strict: true }, deps);

    expect(storage.abortMultipartUpload).toHaveBeenCalledWith(UPLOADS_BUCKET, "old-batch/up.mp4", "up-1");
    expect(storage.deleteObject).toHaveBeenCalledWith(UPLOADS_BUCKET, "old-batch/up.mp4");
    expect(storage.deletePrefix).toHaveBeenCalledWith(UPLOADS_BUCKET, "old-batch-1/");
    expect(storage.deletePrefix).toHaveBeenCalledWith(RESULTS_BUCKET, "old-batch-1/");
    expect(storage.deletePrefix).toHaveBeenCalledWith(UPLOADS_BUCKET, "lists/demo-user-id/");
    expect(deletedModels).toEqual(["uploadSession", "batch", "faceList", "refreshToken"]);
    expect(updatedUsers).toEqual([{ id: "demo-user-id", passwordHash: "hashed:new-password-123" }]);
    expect(storage.getObjectStream).toHaveBeenCalledTimes(1);
    expect(storage.getObjectStream).toHaveBeenCalledWith(UPLOADS_BUCKET, DEMO_SEED_MANIFEST_KEY);
  });
});
