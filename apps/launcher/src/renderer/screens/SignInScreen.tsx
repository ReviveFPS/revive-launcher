import { Button, Panel } from '@revive/ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { revive } from '../revive';

// Sign-in by a code sent by email: one flow for new and returning players. Step one asks for the
// address, step two for the six digits. The api never says whether an address has an account, so neither does this.

/** The api sends at most one code a minute to an address. */
const RESEND_AFTER_S = 60;

export function SignInScreen() {
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  useEffect(() => {
    if (step === 'code') codeInput.current?.focus();
  }, [step]);

  async function sendCode(event?: FormEvent) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    const result = await revive.requestSignInCode(email);
    setBusy(false);
    if (!result.ok) {
      setError(result.error ?? 'The code could not be sent. Try again.');
      return;
    }
    setStep('code');
    setCode('');
    setResendIn(RESEND_AFTER_S);
    setInfo(`If ${email.trim()} can sign in, a code is on its way. It works for 10 minutes.`);
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await revive.signIn(email, code);
    setBusy(false);
    // On success the main process reports the signed-in account and the app leaves this screen.
    if (!result.ok) setError(result.error ?? 'Sign-in failed. Try again.');
  }

  const digits = code.replace(/\D/g, '');

  return (
    <div className="signin">
      <Panel className="signin__panel">
        <h1 className="signin__title">Sign in</h1>
        {step === 'email' ? (
          <form className="signin__form" onSubmit={(event) => void sendCode(event)}>
            <p className="muted">
              Revive is invite-only for now. Enter the email you were invited with and we will send you a
              six-digit code.
            </p>
            <label className="field">
              <span className="field__label">Email</span>
              <input
                className="field__input"
                type="email"
                autoComplete="email"
                autoFocus
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={busy}
              />
            </label>
            {error && <p className="notice notice--error">{error}</p>}
            <Button type="submit" variant="primary" size="lg" disabled={busy || email.trim().length === 0}>
              {busy ? 'Sending…' : 'Send code'}
            </Button>
          </form>
        ) : (
          <form className="signin__form" onSubmit={(event) => void submitCode(event)}>
            {info && <p className="muted">{info}</p>}
            <label className="field">
              <span className="field__label">Code</span>
              <input
                ref={codeInput}
                className="field__input field__input--code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={9}
                value={code}
                onChange={(event) => setCode(event.target.value)}
                disabled={busy}
              />
            </label>
            {error && <p className="notice notice--error">{error}</p>}
            <Button type="submit" variant="primary" size="lg" disabled={busy || digits.length !== 6}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
            <div className="signin__links">
              <button
                type="button"
                className="link"
                disabled={busy || resendIn > 0}
                onClick={() => void sendCode()}
              >
                {resendIn > 0 ? `Send a new code in ${resendIn}s` : 'Send a new code'}
              </button>
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => {
                  setStep('email');
                  setError(null);
                  setInfo(null);
                }}
              >
                Use a different email
              </button>
            </div>
          </form>
        )}
      </Panel>
    </div>
  );
}
