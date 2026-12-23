"use client";

import { useActionState } from "react";
import { adminLogin, type AdminLoginState } from "./actions";

export function AdminLoginForm({ configured }: { configured: boolean }) {
  const [state, action, pending] = useActionState<AdminLoginState, FormData>(adminLogin, null);
  return (
    <div className="panel">
      <h2>Admin login</h2>
      {configured ? (
        <form action={action} className="admin-login">
          <input type="password" name="passcode" placeholder="Admin password" autoFocus autoComplete="current-password" required />
          <button className="btn primary" type="submit" disabled={pending}>{pending ? "Checking…" : "Log in"}</button>
        </form>
      ) : (
        <p className="sub">Admin login isn’t set up yet. Add <code>ADMIN_PASSCODE</code> in Vercel’s environment variables and redeploy.</p>
      )}
      {state && !state.ok && <div className="msg err">{state.error}</div>}
    </div>
  );
}
