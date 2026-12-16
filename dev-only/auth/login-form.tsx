import { devLogin } from "./actions";

export default function DevLoginForm({
  status,
  locked = false,
}: {
  status?: string;
  locked?: boolean;
}) {
  const inputStyle = {
    width: "100%",
    padding: "10px",
    border: "1px solid #cbd5e1",
    borderRadius: "6px",
    background: "#fff",
    color: "#0f172a",
    boxSizing: "border-box" as const,
  };

  return (
    <form
      action={locked ? undefined : devLogin}
      style={{ display: "grid", gap: "12px" }}
    >
      {status === "failed" && (
        <p role="alert">
          Unable to sign in. Check your email address and password.
        </p>
      )}

      {status === "limited" && (
        <p role="alert">
          Sign-in attempts are temporarily limited.
          Please wait up to 15 minutes and try again.
        </p>
      )}

      <label htmlFor="dev-username">Email address</label>
      <input
        id="dev-username"
        name="username"
        type="text"
        autoComplete="username"
        maxLength={100}
        style={inputStyle}
        disabled={locked}
        required
      />

      <label htmlFor="dev-password">Password</label>
      <input
        id="dev-password"
        name="password"
        type="password"
        autoComplete="current-password"
        maxLength={1024}
        style={inputStyle}
        disabled={locked}
        required
      />

      <button type="submit" className="cube-login-button" disabled={locked}>
        Sign in
      </button>
    </form>
  );
}
