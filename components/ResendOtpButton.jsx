// components/ResendOtpButton.jsx
import { useState, useEffect } from 'react';

export default function ResendOtpButton({ phone, role = 'cleaner' }) {
  const [sending, setSending] = useState(false);
  const [deadline, setDeadline] = useState(0);
  const [cooldown, setCooldown] = useState(0);
  const [msg, setMsg] = useState('');
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (!deadline) return;
    const tick = () => setCooldown(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [deadline]);

  function startCooldown(seconds = 60) {
    setCooldown(seconds);
    setDeadline(Date.now() + seconds * 1000);
  }

  async function resend() {
    if (sending || cooldown > 0) return;
    setMsg('');
    setSuccess(false);
    if (!phone) {
      setMsg('Enter your phone number first.');
      return;
    }
    if (role !== 'cleaner') {
      setMsg('Please use the manager phone verification page.');
      return;
    }
    try {
      setSending(true);
      // This component is shown after the cleaner has opted in and requested a code.
      const r = await fetch('/api/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'cleaner', phone, consent: true }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (r.status === 429) {
          const retry = Number(r.headers.get('Retry-After'));
          startCooldown(Number.isFinite(retry) && retry > 0 ? Math.ceil(retry) : 60);
        }
        setMsg(j.message || j.error || 'Could not send a code.');
        return;
      }
      setSuccess(true);
      setMsg('Code sent. Check your SMS.');
      startCooldown();
    } catch (e) {
      setMsg(e?.message || 'Could not send a code.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div style={{ marginTop: 8 }}>
      <button
        type="button"
        onClick={resend}
        disabled={sending || cooldown > 0}
        style={{
          padding: '8px 12px',
          borderRadius: 10,
          border: '1px solid #334155',
          background: '#0b1220',
          color: '#e5e7eb',
          cursor: sending || cooldown ? 'not-allowed' : 'pointer'
        }}
      >
        {sending ? 'Sending…' : cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
      </button>
      {msg && <div role="status" style={{ marginTop: 6, fontSize: 13, color: success ? '#22c55e' : '#fda4af' }}>{msg}</div>}
    </div>
  );
}
