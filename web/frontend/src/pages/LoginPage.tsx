import { FormEvent, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getLimits } from "../api";
import { useAuth } from "../context/AuthContext";

export function LoginPage() {
  const navigate = useNavigate();
  const { signIn } = useAuth();
  const passwordRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState<{ email: string; password: string } | null>(null);

  useEffect(() => {
    let active = true;
    getLimits()
      .then((limits) => {
        if (!active) return;
        if (limits.demo?.email && limits.demo?.password) {
          setDemo(limits.demo);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  function fillDemoCredentials(creds: { email: string; password: string }) {
    setEmail(creds.email);
    setPassword(creds.password);
    setError("");
    passwordRef.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await signIn(email, password);
      navigate("/");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to sign in");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="auth-card" aria-labelledby="login-title">
        <h1 id="login-title">Sign in</h1>
        <form className="auth-form" aria-labelledby="login-title" onSubmit={(event) => void submit(event)}>
          <label htmlFor="login-email">Email</label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
          <label htmlFor="login-password">Password</label>
          <input
            ref={passwordRef}
            id="login-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button className="primary-button" type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="auth-link">
          Need an account? <Link to="/register">Register with a team key</Link>
        </p>
      </section>
      {demo && (
        <aside className="demo-panel" aria-label="Demo credentials">
          <p className="demo-panel-title">Just looking?</p>
          <div className="demo-panel-creds">
            <p>email: {demo.email}</p>
            <p>pass: {demo.password}</p>
          </div>
          <button type="button" className="demo-panel-fill" onClick={() => fillDemoCredentials(demo)}>
            Fill in the form for me
          </button>
        </aside>
      )}
    </>
  );
}
