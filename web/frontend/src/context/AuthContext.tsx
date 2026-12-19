import { createContext, PropsWithChildren, useContext, useEffect, useMemo, useState } from "react";
import { getCurrentUser, login, logout, refreshAccessToken, register } from "../auth";
import { User } from "../types";

type AuthStatus = "loading" | "authenticated" | "unauthenticated";
type AuthContextValue = {
  user: User | null;
  status: AuthStatus;
  signIn: (username: string, password: string) => Promise<void>;
  signUp: (username: string, password: string, registerKey: string) => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: PropsWithChildren) {
  const testMode = import.meta.env.MODE === "test";
  const [user, setUser] = useState<User | null>(testMode ? { id: "test-user", username: "testuser" } : null);
  const [status, setStatus] = useState<AuthStatus>(testMode ? "authenticated" : "loading");

  useEffect(() => {
    if (testMode) return;
    refreshAccessToken().then((token) => {
      setUser(getCurrentUser());
      setStatus(token ? "authenticated" : "unauthenticated");
    });
  }, [testMode]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      status,
      async signIn(username, password) {
        const nextUser = await login(username, password);
        setUser(nextUser);
        setStatus("authenticated");
      },
      async signUp(username, password, registerKey) {
        const nextUser = await register(username, password, registerKey);
        setUser(nextUser);
        setStatus("authenticated");
      },
      async signOut() {
        await logout();
        setUser(null);
        setStatus("unauthenticated");
      },
    }),
    [status, user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}

export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}
