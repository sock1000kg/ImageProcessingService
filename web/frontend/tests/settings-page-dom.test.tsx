// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "../src/App";
import { useAuth } from "../src/context/AuthContext";

vi.mock("../src/context/AuthContext", () => {
  const useAuth = vi.fn();
  return {
    AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useAuth,
    useOptionalAuth: useAuth,
  };
});

describe("Settings page and sidebar routing", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.mocked(useAuth).mockReturnValue({
      status: "authenticated",
      user: { id: "user-123", username: "testuser" },
      signIn: vi.fn().mockResolvedValue(undefined),
      signUp: vi.fn().mockResolvedValue(undefined),
      signOut: vi.fn().mockResolvedValue(undefined),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();

        if (url.includes("/api/system/stats")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ jobs: { COMPLETED: 2 } }),
          } as Response;
        }

        if (url.includes("/api/face-lists")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ lists: [] }),
          } as Response;
        }

        return {
          ok: true,
          status: 200,
          json: async () => ({}),
        } as Response;
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  it("renders a Settings link in the sidebar pointing to /settings", () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );

    const settingsLink = screen.getByRole("link", { name: "Settings" });
    expect(settingsLink.getAttribute("href")).toBe("/settings");
  });

  it("renders the Settings heading and both account forms at /settings", () => {
    render(
      <MemoryRouter initialEntries={["/settings"]}>
        <App />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeDefined();
    expect(screen.getByText("Manage your password and account.")).toBeDefined();
    expect(screen.getByRole("form", { name: "Change password" })).toBeDefined();
    expect(screen.getByRole("form", { name: "Delete account" })).toBeDefined();
  });

  it("renders Overview and allow lists at / without Change password or Delete account forms", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Your workspace" })).toBeDefined();
    expect(await screen.findByRole("heading", { level: 2, name: "Allow lists" })).toBeDefined();
    expect(screen.queryByRole("form", { name: "Change password" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Delete account" })).toBeNull();
  });
});
