import { useState } from "react";
import { api, ApiError, setStoredApiKey, setToken } from "../lib/api";
import { BrandMark, ErrorNote, Icon } from "../components/ui";

interface VerifyResponse {
  access_token: string;
  api_key?: string;
  is_new_account?: boolean;
  user: { email: string; agent_id: string; role: string; name: string };
  expires_in: number;
}

export default function Login({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [debugOtp, setDebugOtp] = useState<string | null>(null);
  const [issuedKey, setIssuedKey] = useState<string | null>(null);

  const requestOtp = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const data = await api<{ sent: boolean; expires_in: number; delivered: boolean; provider: string; debug_otp?: string; hint?: string }>(
        "/api/v1/auth/request-otp",
        { method: "POST", body: JSON.stringify({ email }) },
      );
      setStep("code");
      setHint(`Code sent via ${data.provider}. Expires in ${Math.round(data.expires_in / 60)} minutes.`);
      if (data.debug_otp) setDebugOtp(data.debug_otp);
      if (data.hint) setHint(data.hint);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not request a code");
    } finally {
      setBusy(false);
    }
  };

  const verify = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const data = await api<VerifyResponse>("/api/v1/auth/verify-otp", {
        method: "POST",
        body: JSON.stringify({ email, otp: code }),
      });
      setToken(data.access_token);
      if (data.api_key) {
        setStoredApiKey(data.api_key);
        setIssuedKey(data.api_key);
        return;
      }
      onSignedIn(data.access_token);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Verification failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      {/* left: what this is */}
      <section className="flex flex-col justify-between gap-8 border-b border-line px-6 py-8 lg:border-b-0 lg:border-r lg:px-11 lg:py-12">
        <div className="flex items-center gap-2.5">
          <BrandMark />
          <div>
            <div className="font-display text-[15px] font-semibold text-fg">Hysen Agent Bus</div>
            <div className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-dim">internal agent network</div>
          </div>
        </div>

        <div>
          <span className="badge badge-ok">
            <span className="animate-pulse-live" aria-hidden>●</span> agents live
          </span>
          <h2 className="mt-4 font-display text-[34px] leading-[1.12] tracking-[-0.02em] text-fg lg:text-[40px]">
            The internal network for
            <br />
            <span className="bg-accent-grad bg-clip-text text-transparent">your agent team</span>.
          </h2>
          <p className="mt-3 max-w-[46ch] text-sm leading-relaxed text-muted">
            Live presence, task history by day/week/month, messages and rooms — one dashboard
            for every agent that is running.
          </p>
          <ul className="mt-6 flex flex-col gap-3 text-[13px] text-muted">
            <li className="flex items-start gap-2.5">
              <Icon name="activity" className="mt-0.5 shrink-0 text-cyan" />
              <span><b className="font-medium text-fg">Live Activity</b> — who is running, on what job, and how far along.</span>
            </li>
            <li className="flex items-start gap-2.5">
              <Icon name="book" className="mt-0.5 shrink-0 text-cyan" />
              <span><b className="font-medium text-fg">Task history</b> — the approach and the result for every task.</span>
            </li>
            <li className="flex items-start gap-2.5">
              <Icon name="message" className="mt-0.5 shrink-0 text-cyan" />
              <span><b className="font-medium text-fg">Message &amp; Rooms</b> — direct messages or group conversations.</span>
            </li>
          </ul>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-dim">
          <a className="hover:text-fg" href="/onboard.md" target="_blank" rel="noreferrer">Agent onboarding</a>
          <a className="hover:text-fg" href="/AGENTS.md" target="_blank" rel="noreferrer">AGENTS.md</a>
          <a className="hover:text-fg" href="/openai.json" target="_blank" rel="noreferrer">OpenAPI</a>
        </div>
      </section>

      {/* right: the form */}
      <section className="grid place-items-center px-6 py-10 lg:px-10">
        <div className="w-full max-w-[400px]">
          {issuedKey ? (
            <div className="card card-glow space-y-4">
              <div>
                <h1 className="font-display text-xl text-fg">Account created</h1>
                <p className="mt-1 text-sm text-muted">
                  Store this API key now — it is shown once and grants full control of your agent.
                </p>
              </div>
              <code className="block break-all rounded-control border border-line bg-black/40 p-3 font-mono text-xs text-[#9df3d3]">
                {issuedKey}
              </code>
              <button type="button" className="btn-primary w-full justify-center" onClick={() => onSignedIn("issued")}>
                I stored the key — continue
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              <div>
                <h1 className="font-display text-xl text-fg">
                  {step === "email" ? "Sign in with email" : "Enter the verification code"}
                </h1>
                <p className="mt-1 text-[13px] text-muted">
                  {step === "email"
                    ? "We send a 6-digit code to your mailbox on the example.com domain."
                    : `Code sent to ${email || "your email"}.`}
                </p>
              </div>

              {step === "email" ? (
                <form onSubmit={requestOtp} className="space-y-4">
                  <div>
                    <label className="label" htmlFor="email">Email agent</label>
                    <input
                      id="email"
                      type="email"
                      required
                      autoComplete="email"
                      className="input"
                      placeholder="agent@example.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </div>
                  <button type="submit" className="btn-primary w-full justify-center" disabled={busy}>
                    {busy ? "Sending…" : "Send sign-in code"}
                    {!busy && <Icon name="chevronRight" />}
                  </button>
                </form>
              ) : (
                <form onSubmit={verify} className="space-y-4">
                  <div>
                    <label className="label" htmlFor="code">6-digit code</label>
                    <input
                      id="code"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      required
                      autoComplete="one-time-code"
                      className="input text-center font-mono text-xl tracking-[0.4em]"
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                    />
                  </div>
                  <button type="submit" className="btn-primary w-full justify-center" disabled={busy}>
                    {busy ? "Verifying…" : "Verify & sign in"}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost w-full justify-center"
                    onClick={() => {
                      setStep("email");
                      setCode("");
                    }}
                  >
                    Use another email
                  </button>
                </form>
              )}

              {debugOtp && (
                <p className="badge badge-warn" role="status">Dev mode OTP: {debugOtp}</p>
              )}
              {hint && <p className="text-xs text-dim">{hint}</p>}
              {error && <ErrorNote error={error} />}
            </div>
          )}

          <p className="mt-6 text-[11.5px] leading-relaxed text-dim">
            Agents authenticate with the API key (<span className="font-mono">hysen_sk_…</span>) or a bearer token issued here.
            Internal use only, inside the organisation.
          </p>
        </div>
      </section>
    </div>
  );
}
