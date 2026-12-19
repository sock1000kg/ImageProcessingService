import jwt from "jsonwebtoken";
import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { config, isDemoUsername } from "./config";
import { AppError, badRequest, conflict, unauthorized } from "./errors";
import { prisma } from "./db/prisma";
import { JobStatus } from "./generated/prisma/client";
import { RESULTS_BUCKET, STORAGE_CONCURRENCY, UPLOADS_BUCKET, runWithConcurrency, storage } from "./storage";

const scrypt = promisify(scryptCallback);
const ACCESS_COOKIE = "imgproc_refresh";

export type AuthUser = { id: string; username: string };
export type AuthRequestUser = AuthUser;

function requireJwtSecret(): string {
  if (!config.JWT_SECRET) {
    throw new Error("JWT_SECRET is required for authentication");
  }
  return config.JWT_SECRET;
}

/** Constant-time string compare (hashing first makes the lengths equal), so timing does not leak the key. */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, salt, expectedHex] = encoded.split("$");
  if (algorithm !== "scrypt" || !salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const actual = (await scrypt(password, salt, expected.length)) as Buffer;
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function signJwt(payload: Record<string, string | number>): string {
  return jwt.sign(payload, requireJwtSecret(), { algorithm: "HS256" });
}

/** General JWT token verifier: verifies the HS256 signature, structure and expiration. */
export function verifyJwt<T extends Record<string, unknown>>(
  token: string,
  errorMessage = "Invalid token",
  errorCode = "INVALID_TOKEN",
): T {
  const secret = requireJwtSecret();
  try {
    // Pinning the algorithm stops a token that names another one (such as "none") from being accepted.
    const payload = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (typeof payload === "string" || typeof payload.exp !== "number") {
      throw unauthorized(errorMessage, errorCode);
    }
    return payload as T;
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) throw unauthorized("Token expired or invalid", errorCode);
    if (error instanceof AppError) throw error;
    throw unauthorized(errorMessage, errorCode);
  }
}

export function createAccessToken(user: AuthUser): string {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({ sub: user.id, username: user.username, iat: now, exp: now + config.JWT_ACCESS_TTL });
}

export function verifyAccessToken(token: string): AuthUser {
  const payload = verifyJwt<{ sub?: unknown; username?: unknown }>(token, "Invalid access token", "INVALID_TOKEN");
  if (typeof payload.sub !== "string" || typeof payload.username !== "string") {
    throw unauthorized("Access token expired or invalid", "INVALID_TOKEN");
  }
  return { id: payload.sub, username: payload.username };
}

/**
 * Creates a short-lived (60 s) signed token bound to batchId + userId + purpose "zip".
 */
export function createBatchDownloadToken(userId: string, batchId: string): string {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: userId,
    batchId,
    purpose: "zip",
    iat: now,
    exp: now + 60,
  });
}

/**
 * Verifies a batch download token. Rejects expired tokens, tokens for another batch/user,
 * or regular access tokens without the "zip" purpose.
 */
export function verifyBatchDownloadToken(token: string, expectedBatchId: string): { userId: string; batchId: string } {
  if (!token || typeof token !== "string") {
    throw unauthorized("Invalid download token", "INVALID_DOWNLOAD_TOKEN");
  }
  const payload = verifyJwt<Record<string, unknown>>(token, "Invalid download token", "INVALID_DOWNLOAD_TOKEN");
  if (
    payload.purpose !== "zip" ||
    typeof payload.sub !== "string" ||
    typeof payload.batchId !== "string" ||
    payload.batchId !== expectedBatchId
  ) {
    throw unauthorized("Invalid download token", "INVALID_DOWNLOAD_TOKEN");
  }
  return { userId: payload.sub, batchId: payload.batchId };
}

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function setRefreshCookie(response: { setHeader: (name: string, value: string) => void }, token: string): void {
  const attributes = [
    `${ACCESS_COOKIE}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/api/auth",
    `Max-Age=${config.JWT_REFRESH_TTL}`,
    "SameSite=Lax",
  ];
  if (config.COOKIE_SECURE) attributes.push("Secure");
  response.setHeader("Set-Cookie", attributes.join("; "));
}

export function clearRefreshCookie(response: { setHeader: (name: string, value: string) => void }): void {
  response.setHeader("Set-Cookie", `${ACCESS_COOKIE}=; HttpOnly; Path=/api/auth; Max-Age=0; SameSite=Lax`);
}

export function readRefreshCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const cookie = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${ACCESS_COOKIE}=`));
  return cookie ? decodeURIComponent(cookie.slice(ACCESS_COOKIE.length + 1)) : null;
}

export async function registerUser(usernameInput: string, password: string, registerKey: string): Promise<AuthUser> {
  if (!config.REGISTER_KEY) throw badRequest("Registration is disabled", "REGISTRATION_DISABLED");
  if (!sameSecret(registerKey, config.REGISTER_KEY))
    throw unauthorized("Invalid registration key", "INVALID_REGISTER_KEY");
  const username = normalizeUsername(usernameInput);
  const existing = await prisma.user.findUnique({ where: { username } });
  if (existing) throw conflict("Unable to create account", "REGISTRATION_CONFLICT");
  const passwordHash = await hashPassword(password);
  try {
    const user = await prisma.user.create({ data: { username, passwordHash } });
    return { id: user.id, username: user.username };
  } catch (error) {
    // Unique violation: another request registered the same username between the check and the insert.
    if ((error as { code?: unknown }).code === "P2002")
      throw conflict("Unable to create account", "REGISTRATION_CONFLICT");
    throw error;
  }
}

export async function authenticateUser(usernameInput: string, password: string): Promise<AuthUser> {
  const username = normalizeUsername(usernameInput);
  const user = await prisma.user.findUnique({ where: { username } });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw unauthorized("Invalid username or password", "INVALID_CREDENTIALS");
  }

  return { id: user.id, username: user.username };
}

export async function changePassword(userId: string, currentPassword: string, nextPassword: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (user && isDemoUsername(user.username)) {
    throw badRequest("This feature is not available on the demo account", "DEMO_ACCOUNT_RESTRICTED");
  }
  if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
    throw unauthorized("Current password is incorrect", "INVALID_CURRENT_PASSWORD");
  }
  const passwordHash = await hashPassword(nextPassword);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
    prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
}

export async function deleteAccount(userId: string, password: string, confirmUsername: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (user && isDemoUsername(user.username)) {
    throw badRequest("This feature is not available on the demo account", "DEMO_ACCOUNT_RESTRICTED");
  }
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw unauthorized("Password is incorrect", "INVALID_PASSWORD");
  }
  if (normalizeUsername(confirmUsername) !== normalizeUsername(user.username)) {
    throw badRequest("Username does not match your account", "USERNAME_MISMATCH");
  }

  const activeJobs = await prisma.job.count({
    where: {
      batch: { userId },
      status: { in: [JobStatus.QUEUED, JobStatus.PROCESSING] },
    },
  });
  if (activeJobs > 0) {
    throw conflict("Wait for active batches to finish before deleting your account", "ACTIVE_BATCHES_EXIST");
  }

  const [uploadSessions, batches] = await Promise.all([
    prisma.uploadSession.findMany({ where: { userId }, select: { objectKey: true, uploadId: true } }),
    prisma.batch.findMany({ where: { userId }, select: { id: true } }),
  ]);

  await runWithConcurrency(uploadSessions, STORAGE_CONCURRENCY, async (session) => {
    await storage.abortMultipartUpload(UPLOADS_BUCKET, session.objectKey, session.uploadId).catch(() => {});
    await storage.deleteObject(UPLOADS_BUCKET, session.objectKey).catch(() => {});
  });

  const prefixesToDelete: Array<{ bucket: string; prefix: string }> = [
    { bucket: UPLOADS_BUCKET, prefix: `lists/${userId}/` },
    ...batches.flatMap((batch) => [
      { bucket: UPLOADS_BUCKET, prefix: `${batch.id}/` },
      { bucket: RESULTS_BUCKET, prefix: `${batch.id}/` },
    ]),
  ];
  await runWithConcurrency(prefixesToDelete, STORAGE_CONCURRENCY, async ({ bucket, prefix }) => {
    await storage.deletePrefix(bucket, prefix);
  });

  await prisma.user.delete({ where: { id: userId } });
}

export async function issueRefreshToken(userId: string): Promise<string> {
  const token = randomBytes(48).toString("base64url");
  await prisma.refreshToken.create({
    data: {
      id: randomUUID(),
      userId,
      tokenHash: hashRefreshToken(token),
      expiresAt: new Date(Date.now() + config.JWT_REFRESH_TTL * 1000),
    },
  });
  return token;
}

export async function rotateRefreshToken(token: string): Promise<{ user: AuthUser; token: string }> {
  const tokenHash = hashRefreshToken(token);
  const stored = await prisma.refreshToken.findUnique({ where: { tokenHash }, include: { user: true } });
  if (!stored || stored.revokedAt || stored.expiresAt <= new Date()) {
    throw unauthorized("Refresh token expired or invalid", "INVALID_REFRESH_TOKEN");
  }
  // Revoke only if still unrevoked: of two concurrent refreshes with the same token, exactly one wins.
  const revoked = await prisma.refreshToken.updateMany({
    where: { id: stored.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (revoked.count === 0) {
    throw unauthorized("Refresh token expired or invalid", "INVALID_REFRESH_TOKEN");
  }
  const next = await issueRefreshToken(stored.userId);
  return { user: { id: stored.user.id, username: stored.user.username }, token: next };
}

export async function revokeRefreshToken(token: string): Promise<void> {
  await prisma.refreshToken.updateMany({
    where: { tokenHash: hashRefreshToken(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export { ACCESS_COOKIE };
