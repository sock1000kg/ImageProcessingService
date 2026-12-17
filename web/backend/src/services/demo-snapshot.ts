/**
 * Demo snapshot manifest contract, Zod validation, and S3/concurrency helpers.
 */
import type { Readable } from "node:stream";
import { z } from "zod";
import { JobStatus, Prisma } from "../generated/prisma/client";
import { UPLOADS_BUCKET, storage } from "../storage";

export const DEMO_SEED_PREFIX = "demo-seed/";
export const DEMO_SEED_MANIFEST_KEY = `${DEMO_SEED_PREFIX}manifest.json`;
export const COPY_CONCURRENCY = 8;

const jsonValueSchema = z.custom<Prisma.JsonValue>((val) => val !== undefined);

export const demoSnapshotFaceListSchema = z.object({
  sourceListId: z.string().min(1),
  name: z.string(),
  keys: z.array(z.string()),
  faceNames: z.record(z.string(), z.string()),
  createdAt: z.string(),
});

export const demoSnapshotJobSchema = z.object({
  sourceJobId: z.string().min(1),
  originalFilename: z.string(),
  inputSnapshotKey: z.string().nullable(),
  outputSnapshotKey: z.string().nullable(),
  inputFilename: z.string(),
  outputFilename: z.string(),
  inputBytes: z.number().nullable(),
  resultBytes: z.number().nullable(),
  status: z.nativeEnum(JobStatus),
  progress: z.number(),
  stage: z.string().nullable(),
  resultSummary: jsonValueSchema.nullable(),
  error: jsonValueSchema.nullable(),
  whitelistRefs: z.array(z.number()),
  replacesSourceJobId: z.string().nullable(),
  reviewedAt: z.string().nullable(),
  reviewedTrackIds: z.array(z.number()),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const demoSnapshotBatchSchema = z.object({
  sourceBatchId: z.string().min(1),
  name: z.string(),
  config: jsonValueSchema,
  whitelistKeys: z.array(z.string()),
  whitelistNames: z.record(z.string(), z.string()),
  whitelistDeletedAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  createdAt: z.string(),
  jobs: z.array(demoSnapshotJobSchema),
});

export const demoSnapshotManifestSchema = z.object({
  version: z.literal(1),
  snapshotId: z.string().min(1),
  createdAt: z.string(),
  faceLists: z.array(demoSnapshotFaceListSchema),
  batches: z.array(demoSnapshotBatchSchema),
});

export type DemoSnapshotFaceList = z.infer<typeof demoSnapshotFaceListSchema>;
export type DemoSnapshotJob = z.infer<typeof demoSnapshotJobSchema>;
export type DemoSnapshotBatch = z.infer<typeof demoSnapshotBatchSchema>;
export type DemoSnapshotManifest = z.infer<typeof demoSnapshotManifestSchema>;

/**
 * Runs async tasks with bounded concurrency so large batches copy/delete quickly without saturating S3 connections.
 */
export async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const workerCount = Math.min(limit, items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

/**
 * Copies an object if it exists; returns false on 404 / NoSuchKey / NotFound and rethrows other errors.
 */
export async function copyObjectIfExists(
  s3: Pick<typeof storage, "copyObject">,
  bucket: string,
  sourceKey: string,
  destKey: string,
): Promise<boolean> {
  try {
    await s3.copyObject(bucket, sourceKey, destKey);
    return true;
  } catch (error: unknown) {
    const err = error as { $metadata?: { httpStatusCode?: number }; name?: string; Code?: string };
    if (
      err?.$metadata?.httpStatusCode === 404 ||
      err?.name === "NoSuchKey" ||
      err?.name === "NotFound" ||
      err?.Code === "NoSuchKey"
    ) {
      return false;
    }
    throw error;
  }
}

async function streamToUtf8(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Reads and Zod-validates `uploads/demo-seed/manifest.json`. Returns null when the manifest does not exist.
 */
export async function readDemoManifest(
  s3: Pick<typeof storage, "getObjectStream">,
): Promise<DemoSnapshotManifest | null> {
  const manifestObj = await s3.getObjectStream(UPLOADS_BUCKET, DEMO_SEED_MANIFEST_KEY);
  if (!manifestObj) return null;
  const raw = await streamToUtf8(manifestObj.stream);
  return demoSnapshotManifestSchema.parse(JSON.parse(raw));
}

export function toStringRecord(value: Prisma.JsonValue | null | undefined): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string") result[k] = v;
  }
  return result;
}

export function toJsonInput(value: Prisma.JsonValue | null): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue);
}
