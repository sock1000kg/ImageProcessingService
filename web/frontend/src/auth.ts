import { User } from "./types";

let accessToken: string | null = null;
// The signed-in user from the last login/register/refresh response. After a page reload only the refresh call
// restores the session, so this is where AuthContext gets the user back from.
let currentUser: User | null = null;
let refreshPromise: Promise<string | null> | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
  if (token === null) currentUser = null;
}

export function getCurrentUser(): User | null {
  return currentUser;
}

async function parseResponse<T>(response: Response): Promise<T> {
  const data = (await response.json()) as T;
  if (!response.ok) {
    const message = (data as { error?: { message?: string } }).error?.message ?? "Authentication request failed";
    throw new Error(message);
  }
  return data;
}

export async function login(username: string, password: string): Promise<User> {
  const response = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ username, password }),
  });
  const data = await parseResponse<{ user: User; accessToken: string }>(response);
  setAccessToken(data.accessToken);
  currentUser = data.user;
  return data.user;
}

export async function register(username: string, password: string, registerKey: string): Promise<User> {
  const response = await fetch("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ username, password, registerKey }),
  });
  const data = await parseResponse<{ user: User; accessToken: string }>(response);
  setAccessToken(data.accessToken);
  currentUser = data.user;
  return data.user;
}

export async function refreshAccessToken(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = fetch("/api/auth/refresh", { method: "POST", credentials: "include" })
      .then(async (response) => {
        if (!response.ok) {
          setAccessToken(null);
          return null;
        }
        const data = await parseResponse<{ user: User; accessToken: string }>(response);
        setAccessToken(data.accessToken);
        currentUser = data.user;
        return data.accessToken;
      })
      .catch(() => {
        setAccessToken(null);
        return null;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

export async function logout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
  setAccessToken(null);
}

async function authedAuthRequest(
  path: string,
  method: "POST" | "DELETE",
  body: Record<string, unknown>,
  fallbackError: string,
): Promise<void> {
  const response = await fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    credentials: "include",
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(data.error?.message ?? fallbackError);
  }
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await authedAuthRequest(
    "/api/auth/change-password",
    "POST",
    { currentPassword, newPassword },
    "Could not change password",
  );
}

export async function deleteAccount(password: string, confirmUsername: string): Promise<void> {
  await authedAuthRequest("/api/auth/me", "DELETE", { password, confirmUsername }, "Could not delete account");
  setAccessToken(null);
}
