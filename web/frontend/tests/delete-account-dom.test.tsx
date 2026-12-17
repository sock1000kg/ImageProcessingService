// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as authModule from "../src/auth";
import * as authContextModule from "../src/context/AuthContext";
import { DeleteAccountForm } from "../src/components/DeleteAccountForm";

describe("DeleteAccountForm DOM tests", () => {
  const signOutMock = vi.fn<() => Promise<void>>();

  beforeEach(() => {
    signOutMock.mockReset().mockResolvedValue(undefined);
    vi.spyOn(authContextModule, "useOptionalAuth").mockReturnValue({
      user: { id: "user-1", email: "user@example.com" },
      status: "authenticated",
      signIn: vi.fn(),
      signUp: vi.fn(),
      signOut: signOutMock,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not call deleteAccount when confirmEmail does not match and reports an error via onMessage", async () => {
    const deleteAccountSpy = vi.spyOn(authModule, "deleteAccount").mockResolvedValue(undefined);
    const onMessage = vi.fn();

    render(<DeleteAccountForm onMessage={onMessage} />);

    fireEvent.change(screen.getByLabelText("Confirm your email"), {
      target: { value: "wrong@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "password123" },
    });
    fireEvent.submit(screen.getByRole("form", { name: "Delete account" }));

    await waitFor(() => {
      expect(onMessage).toHaveBeenCalledWith("Email does not match your account", { variant: "error" });
    });
    expect(deleteAccountSpy).not.toHaveBeenCalled();
    expect(signOutMock).not.toHaveBeenCalled();
  });

  it("calls deleteAccount(password, confirmEmail) and signOut() on valid submission", async () => {
    const deleteAccountSpy = vi.spyOn(authModule, "deleteAccount").mockResolvedValue(undefined);
    const onMessage = vi.fn();

    render(<DeleteAccountForm onMessage={onMessage} />);

    fireEvent.change(screen.getByLabelText("Confirm your email"), {
      target: { value: "USER@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "password123" },
    });
    fireEvent.submit(screen.getByRole("form", { name: "Delete account" }));

    await waitFor(() => {
      expect(deleteAccountSpy).toHaveBeenCalledWith("password123", "USER@example.com");
      expect(signOutMock).toHaveBeenCalledTimes(1);
    });
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("surfaces backend error messages via onMessage", async () => {
    vi.spyOn(authModule, "deleteAccount").mockRejectedValue(
      new Error("This feature is not available on the demo account"),
    );
    const onMessage = vi.fn();

    render(<DeleteAccountForm onMessage={onMessage} />);

    fireEvent.change(screen.getByLabelText("Confirm your email"), {
      target: { value: "user@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "password123" },
    });
    fireEvent.submit(screen.getByRole("form", { name: "Delete account" }));

    await waitFor(() => {
      expect(onMessage).toHaveBeenCalledWith("This feature is not available on the demo account", {
        variant: "error",
      });
    });
    expect(signOutMock).not.toHaveBeenCalled();
  });
});
