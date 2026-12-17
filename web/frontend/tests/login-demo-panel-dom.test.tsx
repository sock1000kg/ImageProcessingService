// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { LoginPage } from "../src/pages/LoginPage";
import { useAuth } from "../src/context/AuthContext";

vi.mock("../src/context/AuthContext", () => ({
  useAuth: vi.fn(),
}));

describe("LoginPage demo panel", () => {
  beforeEach(() => {
    vi.mocked(useAuth).mockReturnValue({
      status: "unauthenticated",
      user: null,
      signIn: vi.fn().mockResolvedValue(undefined),
      signUp: vi.fn().mockResolvedValue(undefined),
      signOut: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("hides the Demo credentials aside when GET /api/limits returns demo: null", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          imageUploadMaxBytes: 52428800,
          videoUploadMaxBytes: 209715200,
          batchMaxFiles: 500,
          demo: null,
        }),
      } as Response),
    );

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith("/api/limits", undefined);
    });
    expect(screen.queryByRole("complementary", { name: "Demo credentials" })).toBeNull();
  });

  it("renders demo credentials and fills email, password, and focuses password on click", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          imageUploadMaxBytes: 52428800,
          videoUploadMaxBytes: 209715200,
          batchMaxFiles: 500,
          demo: {
            email: "demo@redactfunnel.local",
            password: "demo-password-123",
          },
        }),
      } as Response),
    );

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    const aside = await screen.findByRole("complementary", { name: "Demo credentials" });
    expect(aside.textContent).toContain("demo@redactfunnel.local");
    expect(aside.textContent).toContain("demo-password-123");

    const fillButton = screen.getByRole("button", { name: "Fill in the form for me" });
    fireEvent.click(fillButton);

    const emailInput = screen.getByLabelText("Email") as HTMLInputElement;
    const passwordInput = screen.getByLabelText("Password") as HTMLInputElement;
    expect(emailInput.value).toBe("demo@redactfunnel.local");
    expect(passwordInput.value).toBe("demo-password-123");
    expect(document.activeElement).toBe(passwordInput);
  });
});
