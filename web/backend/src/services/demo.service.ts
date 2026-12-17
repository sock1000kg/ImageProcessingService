/**
 * Demo account snapshot, seeding, and reset service.
 */
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { Prisma } from "../generated/prisma/client";
import { hashPassword, normalizeEmail } from "../auth";
import { config } from "../config";
import { prisma } from "../db/prisma";
import { RESULTS_BUCKET, UPLOADS_BUCKET, storage } from "../storage";
import {
  COPY_CONCURRENCY,
  DEMO_SEED_MANIFEST_KEY,
  DEMO_SEED_PREFIX,
  DemoSnapshotBatch,
  DemoSnapshotFaceList,
  DemoSnapshotManifest,
  copyObjectIfExists,
  readDemoManifest,
  runWithConcurrency,
  toJsonInput,
  toStringRecord,
} from "./demo-snapshot";

export { DEMO_SEED_MANIFEST_KEY, DEMO_SEED_PREFIX };
export type { DemoSnapshotBatch, DemoSnapshotFaceList, DemoSnapshotJob, DemoSnapshotManifest } from "./demo-snapshot";

export interface DemoServiceDeps {
  prisma?: typeof prisma;
  storage?: typeof storage;
  config?: {
    DEMO_USER_EMAIL: string;
    DEMO_USER_PASSWORD?: string;
  };
  hashPassword?: typeof hashPassword;
  randomUUID?: () => string;
  log?: (message: string) => void;
}

function resolveDeps(deps?: DemoServiceDeps) {
  return {
    prisma: deps?.prisma ?? prisma,
    storage: deps?.storage ?? storage,
    config: deps?.config ?? config,
    hashPassword: deps?.hashPassword ?? hashPassword,
    randomUUID: deps?.randomUUID ?? randomUUID,
    log: deps?.log ?? console.log,
  };
}

/**
 * Idempotently ensures the demo user exists in PostgreSQL.
 */
export async function ensureDemoUser(deps?: DemoServiceDeps) {
  const d = resolveDeps(deps);
  const email = normalizeEmail(d.config.DEMO_USER_EMAIL);
  const existing = await d.prisma.user.findUnique({ where: { email } });
  if (existing) {
    d.log("Demo user already exists");
    return existing;
  }
  if (!d.config.DEMO_USER_PASSWORD) {
    throw new Error("DEMO_USER_PASSWORD is required to create the demo user");
  }
  const passwordHash = await d.hashPassword(d.config.DEMO_USER_PASSWORD);
  const user = await d.prisma.user.create({
    data: { email, passwordHash },
  });
  d.log("Demo user created");
  return user;
}

/**
 * Snapshots a source user's face lists and batches (strictly read-only on source) into a versioned
 * `uploads/demo-seed/<snapshotId>/` prefix, writes `uploads/demo-seed/manifest.json` last, and
 * then removes the previous snapshot prefix.
 */
export async function snapshotDemoFromUser(
  options: { email: string; batchIds?: string[] },
  deps?: DemoServiceDeps,
): Promise<{ faceLists: number; batches: number; jobs: number; objectsCopied: number }> {
  const d = resolveDeps(deps);
  const sourceEmail = normalizeEmail(options.email);
  const sourceUser = await d.prisma.user.findUnique({ where: { email: sourceEmail } });
  if (!sourceUser) {
    throw new Error(`Source user not found: ${sourceEmail}`);
  }

  const [faceLists, batches, previousManifest] = await Promise.all([
    d.prisma.faceList.findMany({
      where: { userId: sourceUser.id },
      orderBy: { createdAt: "asc" },
    }),
    d.prisma.batch.findMany({
      where: {
        userId: sourceUser.id,
        deleteRequestedAt: null,
        ...(options.batchIds && options.batchIds.length > 0 ? { id: { in: options.batchIds } } : {}),
      },
      orderBy: { createdAt: "asc" },
      include: { jobs: { orderBy: { createdAt: "asc" } } },
    }),
    readDemoManifest(d.storage).catch(() => null),
  ]);

  const previousSnapshotId = previousManifest?.snapshotId;
  const snapshotId = d.randomUUID();
  const snapshotPrefix = `${DEMO_SEED_PREFIX}${snapshotId}/`;

  const copyTasks: Array<{ bucket: string; sourceKey: string; destKey: string }> = [];
  const faceListKeyMap = new Map<string, string>();

  for (const list of faceLists) {
    for (const sourceKey of list.keys) {
      const destKey = `${snapshotPrefix}lists/${list.id}/${posix.basename(sourceKey)}`;
      copyTasks.push({ bucket: UPLOADS_BUCKET, sourceKey, destKey });
      faceListKeyMap.set(sourceKey, destKey);
    }
  }

  for (const batch of batches) {
    for (const sourceKey of batch.whitelistKeys) {
      if (!faceListKeyMap.has(sourceKey)) {
        const destKey = `${snapshotPrefix}batches/${batch.id}/whitelist/${posix.basename(sourceKey)}`;
        copyTasks.push({ bucket: UPLOADS_BUCKET, sourceKey, destKey });
      }
    }
    for (const job of batch.jobs) {
      copyTasks.push({
        bucket: UPLOADS_BUCKET,
        sourceKey: job.inputKey,
        destKey: `${snapshotPrefix}batches/${batch.id}/${job.id}/${posix.basename(job.inputKey)}`,
      });
      copyTasks.push({
        bucket: RESULTS_BUCKET,
        sourceKey: job.outputKey,
        destKey: `${snapshotPrefix}batches/${batch.id}/${job.id}/${posix.basename(job.outputKey)}`,
      });
    }
  }

  const copiedKeys = new Set<string>();
  await runWithConcurrency(copyTasks, COPY_CONCURRENCY, async (task) => {
    if (await copyObjectIfExists(d.storage, task.bucket, task.sourceKey, task.destKey)) {
      copiedKeys.add(`${task.bucket}/${task.destKey}`);
    }
  });

  const snapshotFaceLists: DemoSnapshotFaceList[] = faceLists.map((list) => {
    const rawFaceNames = toStringRecord(list.faceNames);
    const snapshotKeys: string[] = [];
    const snapshotFaceNames: Record<string, string> = {};

    for (const sourceKey of list.keys) {
      const snapshotKey = faceListKeyMap.get(sourceKey)!;
      if (!copiedKeys.has(`${UPLOADS_BUCKET}/${snapshotKey}`)) continue;
      snapshotKeys.push(snapshotKey);
      if (rawFaceNames[sourceKey]) snapshotFaceNames[snapshotKey] = rawFaceNames[sourceKey];
    }

    return {
      sourceListId: list.id,
      name: list.name,
      keys: snapshotKeys,
      faceNames: snapshotFaceNames,
      createdAt: list.createdAt.toISOString(),
    };
  });

  let totalJobs = 0;
  const snapshotBatches: DemoSnapshotBatch[] = batches.map((batch) => {
    const rawWhitelistNames = toStringRecord(batch.whitelistNames);
    const snapshotWhitelistKeys: string[] = [];
    const snapshotWhitelistNames: Record<string, string> = {};
    const indexMap = new Map<number, number>();

    batch.whitelistKeys.forEach((sourceKey, oldIdx) => {
      const snapshotKey =
        faceListKeyMap.get(sourceKey) ?? `${snapshotPrefix}batches/${batch.id}/whitelist/${posix.basename(sourceKey)}`;
      if (!copiedKeys.has(`${UPLOADS_BUCKET}/${snapshotKey}`)) return;
      indexMap.set(oldIdx, snapshotWhitelistKeys.length);
      snapshotWhitelistKeys.push(snapshotKey);
      if (rawWhitelistNames[sourceKey]) snapshotWhitelistNames[snapshotKey] = rawWhitelistNames[sourceKey];
    });

    const snapshotJobs = batch.jobs.map((job) => {
      totalJobs++;
      const inputFilename = posix.basename(job.inputKey);
      const outputFilename = posix.basename(job.outputKey);
      const inputDestKey = `${snapshotPrefix}batches/${batch.id}/${job.id}/${inputFilename}`;
      const outputDestKey = `${snapshotPrefix}batches/${batch.id}/${job.id}/${outputFilename}`;

      return {
        sourceJobId: job.id,
        originalFilename: job.originalFilename,
        inputSnapshotKey: copiedKeys.has(`${UPLOADS_BUCKET}/${inputDestKey}`) ? inputDestKey : null,
        outputSnapshotKey: copiedKeys.has(`${RESULTS_BUCKET}/${outputDestKey}`) ? outputDestKey : null,
        inputFilename,
        outputFilename,
        inputBytes: job.inputBytes,
        resultBytes: job.resultBytes,
        status: job.status,
        progress: job.progress,
        stage: job.stage,
        resultSummary: job.resultSummary,
        error: job.error,
        whitelistRefs: job.whitelistRefs.flatMap((idx) => (indexMap.has(idx) ? [indexMap.get(idx)!] : [])),
        replacesSourceJobId: job.replacesJobId,
        reviewedAt: job.reviewedAt ? job.reviewedAt.toISOString() : null,
        reviewedTrackIds: job.reviewedTrackIds,
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString(),
      };
    });

    return {
      sourceBatchId: batch.id,
      name: batch.name,
      config: batch.config,
      whitelistKeys: snapshotWhitelistKeys,
      whitelistNames: snapshotWhitelistNames,
      whitelistDeletedAt: batch.whitelistDeletedAt ? batch.whitelistDeletedAt.toISOString() : null,
      startedAt: batch.startedAt ? batch.startedAt.toISOString() : null,
      createdAt: batch.createdAt.toISOString(),
      jobs: snapshotJobs,
    };
  });

  const manifest: DemoSnapshotManifest = {
    version: 1,
    snapshotId,
    createdAt: new Date().toISOString(),
    faceLists: snapshotFaceLists,
    batches: snapshotBatches,
  };

  await d.storage.putObject(
    UPLOADS_BUCKET,
    DEMO_SEED_MANIFEST_KEY,
    JSON.stringify(manifest, null, 2),
    "application/json",
  );

  if (previousSnapshotId && previousSnapshotId !== snapshotId) {
    const oldPrefix = `${DEMO_SEED_PREFIX}${previousSnapshotId}/`;
    await Promise.all([
      d.storage.deletePrefix(UPLOADS_BUCKET, oldPrefix).catch(() => {}),
      d.storage.deletePrefix(RESULTS_BUCKET, oldPrefix).catch(() => {}),
    ]);
  }

  return {
    faceLists: snapshotFaceLists.length,
    batches: snapshotBatches.length,
    jobs: totalJobs,
    objectsCopied: copiedKeys.size,
  };
}

/**
 * Idempotently seeds the demo account from `uploads/demo-seed/manifest.json`.
 */
export async function seedDemoAccount(
  options?: { strict?: boolean; preloadedManifest?: DemoSnapshotManifest | null },
  deps?: DemoServiceDeps,
): Promise<void> {
  const d = resolveDeps(deps);
  const demoUser = await ensureDemoUser(d);

  const [existingBatches, existingFaceLists] = await Promise.all([
    d.prisma.batch.count({ where: { userId: demoUser.id } }),
    d.prisma.faceList.count({ where: { userId: demoUser.id } }),
  ]);

  if (existingBatches > 0 || existingFaceLists > 0) {
    d.log("Demo account already seeded");
    return;
  }

  const manifest =
    options?.preloadedManifest !== undefined ? options.preloadedManifest : await readDemoManifest(d.storage);
  if (!manifest) {
    if (options?.strict) {
      throw new Error("Demo snapshot manifest not found at uploads/demo-seed/manifest.json");
    }
    d.log("Demo snapshot manifest not found; skipping seed");
    return;
  }

  const copyTasks: Array<{ bucket: string; sourceKey: string; destKey: string }> = [];
  const snapshotToRestoredKey = new Map<string, string>();
  const faceListRows: Prisma.FaceListCreateManyInput[] = [];

  for (const fl of manifest.faceLists) {
    const newListId = d.randomUUID();
    const restoredKeys: string[] = [];
    const restoredFaceNames: Record<string, string> = {};

    for (const snapKey of fl.keys) {
      const restoredKey = `lists/${demoUser.id}/${newListId}/${posix.basename(snapKey)}`;
      copyTasks.push({ bucket: UPLOADS_BUCKET, sourceKey: snapKey, destKey: restoredKey });
      snapshotToRestoredKey.set(snapKey, restoredKey);
      restoredKeys.push(restoredKey);
      if (fl.faceNames[snapKey]) restoredFaceNames[restoredKey] = fl.faceNames[snapKey];
    }

    faceListRows.push({
      id: newListId,
      userId: demoUser.id,
      name: fl.name,
      keys: restoredKeys,
      faceNames: restoredFaceNames,
      createdAt: new Date(fl.createdAt),
    });
  }

  const batchInserts: Array<{
    batch: Prisma.BatchUncheckedCreateInput;
    jobs: Prisma.JobCreateManyInput[];
  }> = [];

  for (const batch of manifest.batches) {
    const newBatchId = d.randomUUID();
    const jobIdMap = new Map<string, string>();
    for (const job of batch.jobs) {
      jobIdMap.set(job.sourceJobId, d.randomUUID());
    }

    const restoredWhitelistKeys: string[] = [];
    const restoredWhitelistNames: Record<string, string> = {};

    for (const snapKey of batch.whitelistKeys) {
      const mappedFaceListKey = snapshotToRestoredKey.get(snapKey);
      const restoredKey = mappedFaceListKey ?? `${newBatchId}/whitelist/${posix.basename(snapKey)}`;
      if (!mappedFaceListKey) {
        copyTasks.push({ bucket: UPLOADS_BUCKET, sourceKey: snapKey, destKey: restoredKey });
      }
      restoredWhitelistKeys.push(restoredKey);
      if (batch.whitelistNames[snapKey]) restoredWhitelistNames[restoredKey] = batch.whitelistNames[snapKey];
    }

    const jobRows: Prisma.JobCreateManyInput[] = batch.jobs.map((job) => {
      const newJobId = jobIdMap.get(job.sourceJobId)!;
      const inputKey = `${newBatchId}/${newJobId}/${job.inputFilename}`;
      const outputKey = `${newBatchId}/${newJobId}/${job.outputFilename}`;

      if (job.inputSnapshotKey) {
        copyTasks.push({ bucket: UPLOADS_BUCKET, sourceKey: job.inputSnapshotKey, destKey: inputKey });
      }
      if (job.outputSnapshotKey) {
        copyTasks.push({ bucket: RESULTS_BUCKET, sourceKey: job.outputSnapshotKey, destKey: outputKey });
      }

      return {
        id: newJobId,
        batchId: newBatchId,
        originalFilename: job.originalFilename,
        inputKey,
        outputKey,
        inputBytes: job.inputBytes,
        resultBytes: job.resultBytes,
        status: job.status,
        progress: job.progress,
        stage: job.stage,
        resultSummary: toJsonInput(job.resultSummary),
        error: toJsonInput(job.error),
        whitelistRefs: job.whitelistRefs,
        replacesJobId: job.replacesSourceJobId ? (jobIdMap.get(job.replacesSourceJobId) ?? null) : null,
        reviewedAt: job.reviewedAt ? new Date(job.reviewedAt) : null,
        reviewedTrackIds: job.reviewedTrackIds,
        createdAt: new Date(job.createdAt),
        updatedAt: new Date(job.updatedAt),
      };
    });

    batchInserts.push({
      batch: {
        id: newBatchId,
        userId: demoUser.id,
        name: batch.name,
        config: batch.config as Prisma.InputJsonValue,
        whitelistKeys: restoredWhitelistKeys,
        whitelistNames: restoredWhitelistNames,
        whitelistDeletedAt: batch.whitelistDeletedAt ? new Date(batch.whitelistDeletedAt) : null,
        startedAt: batch.startedAt ? new Date(batch.startedAt) : null,
        createdAt: new Date(batch.createdAt),
      },
      jobs: jobRows,
    });
  }

  await runWithConcurrency(copyTasks, COPY_CONCURRENCY, async (task) => {
    await d.storage.copyObject(task.bucket, task.sourceKey, task.destKey);
  });

  await d.prisma.$transaction(async (tx) => {
    if (faceListRows.length > 0) {
      await tx.faceList.createMany({ data: faceListRows });
    }
    for (const entry of batchInserts) {
      await tx.batch.create({ data: entry.batch });
      if (entry.jobs.length > 0) {
        await tx.job.createMany({ data: entry.jobs });
      }
    }
  });

  d.log(`Demo account seeded (${faceListRows.length} face lists, ${batchInserts.length} batches)`);
}

/**
 * Validates `uploads/demo-seed/manifest.json` first, then wipes the demo user's MinIO objects and
 * DB rows in a transaction, updates password hash if configured, and re-seeds from the preloaded manifest.
 */
export async function resetDemoAccount(options?: { strict?: boolean }, deps?: DemoServiceDeps): Promise<void> {
  const d = resolveDeps(deps);
  const strict = options?.strict ?? true;

  const manifest = await readDemoManifest(d.storage);
  if (!manifest && strict) {
    throw new Error("Demo snapshot manifest not found at uploads/demo-seed/manifest.json");
  }

  const email = normalizeEmail(d.config.DEMO_USER_EMAIL);
  const demoUser = await d.prisma.user.findUnique({ where: { email } });

  if (!demoUser) {
    await seedDemoAccount({ strict, preloadedManifest: manifest }, d);
    return;
  }

  const [uploadSessions, batches] = await Promise.all([
    d.prisma.uploadSession.findMany({
      where: { userId: demoUser.id },
      select: { id: true, objectKey: true, uploadId: true },
    }),
    d.prisma.batch.findMany({
      where: { userId: demoUser.id },
      select: { id: true },
    }),
  ]);

  await runWithConcurrency(uploadSessions, COPY_CONCURRENCY, async (session) => {
    await d.storage.abortMultipartUpload(UPLOADS_BUCKET, session.objectKey, session.uploadId).catch(() => {});
    await d.storage.deleteObject(UPLOADS_BUCKET, session.objectKey).catch(() => {});
  });

  const prefixesToDelete: Array<{ bucket: string; prefix: string }> = [
    ...batches.flatMap((batch) => [
      { bucket: UPLOADS_BUCKET, prefix: `${batch.id}/` },
      { bucket: RESULTS_BUCKET, prefix: `${batch.id}/` },
    ]),
    { bucket: UPLOADS_BUCKET, prefix: `lists/${demoUser.id}/` },
  ];
  await runWithConcurrency(prefixesToDelete, COPY_CONCURRENCY, async ({ bucket, prefix }) => {
    await d.storage.deletePrefix(bucket, prefix);
  });

  const nextPasswordHash = d.config.DEMO_USER_PASSWORD ? await d.hashPassword(d.config.DEMO_USER_PASSWORD) : null;

  await d.prisma.$transaction(async (tx) => {
    await tx.uploadSession.deleteMany({ where: { userId: demoUser.id } });
    await tx.batch.deleteMany({ where: { userId: demoUser.id } });
    await tx.faceList.deleteMany({ where: { userId: demoUser.id } });
    await tx.refreshToken.deleteMany({ where: { userId: demoUser.id } });
    if (nextPasswordHash) {
      await tx.user.update({
        where: { id: demoUser.id },
        data: { passwordHash: nextPasswordHash },
      });
    }
  });

  await seedDemoAccount({ strict, preloadedManifest: manifest }, d);
}
