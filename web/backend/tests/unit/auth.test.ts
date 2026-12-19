import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/db/prisma", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    refreshToken: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    job: {
      count: vi.fn(),
    },
    uploadSession: {
      findMany: vi.fn(),
    },
    batch: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("../../src/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/storage")>();
  return {
    ...actual,
    UPLOADS_BUCKET: "uploads",
    RESULTS_BUCKET: "results",
    storage: {
      abortMultipartUpload: vi.fn().mockResolvedValue(undefined),
      deleteObject: vi.fn().mockResolvedValue(undefined),
      deletePrefix: vi.fn().mockResolvedValue(undefined),
    },
  };
});

import { config } from "../../src/config";
import { prisma } from "../../src/db/prisma";
import { storage } from "../../src/storage";
import {
  changePassword,
  createAccessToken,
  deleteAccount,
  hashPassword,
  normalizeUsername,
  registerUser,
  rotateRefreshToken,
  verifyAccessToken,
  verifyPassword,
} from "../../src/auth";
import { deleteAccountHandler, loginHandler, registerHandler } from "../../src/controllers/auth.controller";

describe("Authentication primitives", () => {
  beforeEach(() => {
    config.JWT_SECRET = "test-secret-with-at-least-32-characters";
  });

  it("normalizes username consistently", () => {
    expect(normalizeUsername("  Alice_1.Doe ")).toBe("alice_1.doe");
  });

  it("hashes and verifies passwords without storing the original value", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash).not.toContain("correct horse");
    expect(await verifyPassword("correct horse battery staple", hash)).toBe(true);
    expect(await verifyPassword("wrong password", hash)).toBe(false);
  });

  it("signs and verifies an access token", () => {
    const user = { id: "user-1", username: "alice" };
    expect(verifyAccessToken(createAccessToken(user))).toEqual(user);
  });

  it("rejects a tampered access token", () => {
    const token = createAccessToken({ id: "user-1", username: "alice" });
    expect(() => verifyAccessToken(`${token}tampered`)).toThrow("Invalid access token");
  });
});

describe("Username validation", () => {
  beforeEach(() => {
    config.JWT_SECRET = "test-secret-with-at-least-32-characters";
    config.REGISTER_KEY = "team-key";
    vi.clearAllMocks();
  });

  it.each(["ab", "user@example.com", "has space", "bad!char"])(
    "rejects invalid username %s on register and login",
    async (badUsername) => {
      const nextReg = vi.fn();
      await registerHandler(
        { body: { username: badUsername, password: "password123", registerKey: "team-key" } } as never,
        {} as never,
        nextReg,
      );
      expect(nextReg).toHaveBeenCalledTimes(1);
      expect(nextReg.mock.calls[0][0].name).toBe("ZodError");

      const nextLogin = vi.fn();
      await loginHandler({ body: { username: badUsername, password: "password123" } } as never, {} as never, nextLogin);
      expect(nextLogin).toHaveBeenCalledTimes(1);
      expect(nextLogin.mock.calls[0][0].name).toBe("ZodError");
    },
  );

  it.each(["demo", "alice_1", "john.doe", "my-user"])("accepts valid username %s on register", async (goodUsername) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.create).mockResolvedValue({
      id: "user-1",
      username: goodUsername,
    } as never);
    vi.mocked(prisma.refreshToken.create).mockResolvedValue({} as never);

    let statusCode = 0;
    let payload: unknown;
    const res = {
      setHeader: vi.fn(),
      status: (code: number) => {
        statusCode = code;
        return res;
      },
      json: (body: unknown) => {
        payload = body;
        return res;
      },
    } as never;
    const next = vi.fn();

    await registerHandler(
      { body: { username: goodUsername, password: "password123", registerKey: "team-key" } } as never,
      res,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(statusCode).toBe(201);
    expect((payload as { user: { username: string } }).user.username).toBe(goodUsername);
  });
});

describe("Refresh rotation and registration races", () => {
  beforeEach(() => {
    config.JWT_SECRET = "test-secret-with-at-least-32-characters";
    config.REGISTER_KEY = "team-key";
    vi.clearAllMocks();
  });

  it("rejects the second of two concurrent refreshes with the same token", async () => {
    const stored = {
      id: "token-1",
      userId: "user-1",
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { id: "user-1", username: "alice" },
    };
    vi.mocked(prisma.refreshToken.findUnique).mockResolvedValue(stored as never);
    // The first revoke updates the row; the second finds it already revoked.
    vi.mocked(prisma.refreshToken.updateMany).mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    vi.mocked(prisma.refreshToken.create).mockResolvedValue({} as never);

    const results = await Promise.allSettled([rotateRefreshToken("raw"), rotateRefreshToken("raw")]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
  });

  it("returns 409 when a concurrent registration wins the unique username insert", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.create).mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    await expect(registerUser("alice", "password123", "team-key")).rejects.toMatchObject({
      status: 409,
      code: "REGISTRATION_CONFLICT",
    });
  });

  it("rejects a wrong registration key", async () => {
    await expect(registerUser("alice", "password123", "nope")).rejects.toMatchObject({ status: 401 });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("rejects changePassword for the configured demo user with 400 DEMO_ACCOUNT_RESTRICTED", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "demo-id",
      username: "demo",
      passwordHash: "unused",
    } as never);
    await expect(changePassword("demo-id", "old-password-123", "new-password-123")).rejects.toMatchObject({
      status: 400,
      code: "DEMO_ACCOUNT_RESTRICTED",
    });
  });
});

describe("Account deletion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects demo account deletion with 400 DEMO_ACCOUNT_RESTRICTED", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "demo-id",
      username: "demo",
      passwordHash: "unused",
    } as never);

    await expect(deleteAccount("demo-id", "password123", "demo")).rejects.toMatchObject({
      status: 400,
      code: "DEMO_ACCOUNT_RESTRICTED",
    });
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it("rejects wrong password with 401 INVALID_PASSWORD", async () => {
    const passwordHash = await hashPassword("correct-password-123");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user-1",
      username: "alice",
      passwordHash,
    } as never);

    await expect(deleteAccount("user-1", "wrong-password-123", "alice")).rejects.toMatchObject({
      status: 401,
      code: "INVALID_PASSWORD",
    });
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it("rejects mismatched confirmUsername with 400 USERNAME_MISMATCH", async () => {
    const passwordHash = await hashPassword("correct-password-123");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user-1",
      username: "alice",
      passwordHash,
    } as never);

    await expect(deleteAccount("user-1", "correct-password-123", "bob")).rejects.toMatchObject({
      status: 400,
      code: "USERNAME_MISMATCH",
    });
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it("rejects deletion when user has QUEUED or PROCESSING jobs with 409 ACTIVE_BATCHES_EXIST", async () => {
    const passwordHash = await hashPassword("correct-password-123");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user-1",
      username: "alice",
      passwordHash,
    } as never);
    vi.mocked(prisma.job.count).mockResolvedValue(2);

    await expect(deleteAccount("user-1", "correct-password-123", "  ALICE ")).rejects.toMatchObject({
      status: 409,
      code: "ACTIVE_BATCHES_EXIST",
    });
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it("cleans up MinIO objects, deletes user row, clears refresh cookie, and returns 204 on success", async () => {
    const passwordHash = await hashPassword("correct-password-123");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user-1",
      username: "alice",
      passwordHash,
    } as never);
    vi.mocked(prisma.job.count).mockResolvedValue(0);
    vi.mocked(prisma.uploadSession.findMany).mockResolvedValue([
      { objectKey: "batch-1/video.mp4", uploadId: "upload-1" },
    ] as never);
    vi.mocked(prisma.batch.findMany).mockResolvedValue([{ id: "batch-1" }, { id: "batch-2" }] as never);
    vi.mocked(prisma.user.delete).mockResolvedValue({ id: "user-1" } as never);

    const headers: Record<string, string> = {};
    let statusCode = 0;
    let ended = false;
    const req = {
      authUser: { id: "user-1", username: "alice" },
      body: { password: "correct-password-123", confirmUsername: "alice" },
    } as never;
    const res = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
      status: (code: number) => {
        statusCode = code;
        return res;
      },
      end: () => {
        ended = true;
      },
    } as never;
    const next = vi.fn();

    await deleteAccountHandler(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(storage.abortMultipartUpload).toHaveBeenCalledWith("uploads", "batch-1/video.mp4", "upload-1");
    expect(storage.deleteObject).toHaveBeenCalledWith("uploads", "batch-1/video.mp4");
    expect(storage.deletePrefix).toHaveBeenCalledWith("uploads", "lists/user-1/");
    expect(storage.deletePrefix).toHaveBeenCalledWith("uploads", "batch-1/");
    expect(storage.deletePrefix).toHaveBeenCalledWith("results", "batch-1/");
    expect(storage.deletePrefix).toHaveBeenCalledWith("uploads", "batch-2/");
    expect(storage.deletePrefix).toHaveBeenCalledWith("results", "batch-2/");
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: "user-1" } });
    expect(headers["Set-Cookie"]).toContain("imgproc_refresh=;");
    expect(headers["Set-Cookie"]).toContain("Max-Age=0");
    expect(statusCode).toBe(204);
    expect(ended).toBe(true);
  });
});
