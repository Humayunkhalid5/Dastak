import { useEffect, useRef, useState } from 'react';
import api from '../../services/api';
import { useLiveQuery, invalidate } from '../../hooks/useLiveQuery';
import { useLiveEvent } from '../../hooks/useRealtime';
import { useFeedback } from '../../hooks/useFeedback';
import { Alert, Spinner } from '../ui';

// Same rules as server/src/payments/tid.js (keep the two in step).
const normalizeTid = (value) => String(value ?? '').trim().replace(/\s+/g, '').toUpperCase();
function tidProblem(value) {
  const tid = normalizeTid(value);
  if (tid.length < 6 || tid.length > 35) return 'A transaction ID (TID) is 6 to 35 characters long. Copy it from your bank or wallet app.';
  if (!/^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(tid)) return 'A TID can only have letters, numbers and single dashes.';
  if (tid.replace(/\D/g, '').length < 4) return 'A TID has at least 4 numbers in it. Copy it exactly from your bank or wallet app.';
  const plain = tid.replace(/-/g, '');
  const sequence = /^\d{3,}$/.test(plain) && new Set([...plain].slice(1).map((ch, i) => (Number(ch) - Number(plain[i]) + 10) % 10)).size === 1 && [1, 9].includes((Number(plain[1]) - Number(plain[0]) + 10) % 10);
  if (/^(.)\1+$/.test(plain) || sequence) return 'This does not look like a real TID. Copy it exactly from your bank or wallet app.';
  return '';
}

const pkr = (value) => `Rs. ${Number(value || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function useCountdown(until) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  if (!until) return null;
  const left = Math.max(0, new Date(until).getTime() - now);
  const minutes = Math.floor(left / 60000);
  const seconds = Math.floor((left % 60000) / 1000);
  return { left, label: `${minutes}:${String(seconds).padStart(2, '0')}` };
}

function CopyRow({ label, value, mono }) {
  const { toast } = useFeedback();
  const copy = async () => {
    try { await navigator.clipboard.writeText(String(value)); toast.success(`${label} copied.`); } catch { /* clipboard blocked */ }
  };
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <dt className="text-[12.5px] text-subtle">{label}</dt>
      <dd className={`flex min-w-0 items-center gap-1 text-right text-[13.5px] font-semibold ${mono ? 'font-mono' : ''}`}>
        <span className="truncate">{value}</span>
        <button type="button" onClick={copy} className="btn btn-ghost btn-icon btn-sm" aria-label={`Copy ${label}`}><span className="material-symbols-outlined text-[17px]">content_copy</span></button>
      </dd>
    </div>
  );
}

const readFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error('Could not read the screenshot'));
  reader.readAsDataURL(file);
});

/**
 * Raast prepayment for one booking: QR with the exact amount, bank details,
 * countdown, proof form and live status. Renders nothing when no payment is needed.
 */
function RaastPaymentPanel({ bookingId, compact = false }) {
  const key = bookingId ? `/bookings/${bookingId}/payment` : null;
  const { data, loading, refresh } = useLiveQuery(key, { events: ['payment:event'], interval: 20000, keepPrevious: true });
  const { toast } = useFeedback();
  const payment = data?.payment;
  const countdown = useCountdown(payment?.state === 'PENDING_PAYMENT' ? payment.expiresAt : null);
  const [tid, setTid] = useState('');
  const [screenshot, setScreenshot] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const fileInput = useRef(null);
  const expiredOnce = useRef(false);

  useLiveEvent('payment:event', (event) => {
    if (String(event?.bookingId) !== String(bookingId)) return;
    if (event.type === 'payment:approved') toast.success('Payment confirmed. The business can start your job now.', { title: 'Paid' });
    if (event.type === 'payment:rejected') toast.error(event.rejectedReason || 'The payment could not be confirmed.', { title: 'Payment not confirmed' });
    invalidate(`/bookings/${bookingId}/tracking`, '/bookings');
  });

  // When the timer runs out, ask the server once (the sweeper marks it expired).
  useEffect(() => {
    if (countdown && countdown.left === 0 && !expiredOnce.current) { expiredOnce.current = true; setTimeout(refresh, 16000); }
  }, [countdown, refresh]);

  if (!bookingId || loading || !payment?.required) return null;

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    const cleanTid = normalizeTid(tid);
    if (!cleanTid && !screenshot) { setError('Add the transaction ID (TID) or a screenshot of the payment.'); return; }
    if (cleanTid && tidProblem(cleanTid)) { setError(tidProblem(cleanTid)); return; }
    setBusy('proof');
    try {
      await api.post(`/bookings/${bookingId}/submit-proof`, { tid: cleanTid || undefined, screenshot: screenshot?.data || undefined });
      toast.success('Thanks. We are checking your payment now.');
      setTid(''); setScreenshot(null);
      refresh();
    } catch (requestError) { setError(requestError.message); }
    finally { setBusy(''); }
  };

  const renew = async () => {
    setBusy('renew'); setError('');
    try { await api.post(`/bookings/${bookingId}/payment/renew`, {}); expiredOnce.current = false; refresh(); }
    catch (requestError) { setError(requestError.message); }
    finally { setBusy(''); }
  };

  const pick = async (file) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setError('Use a PNG, JPG or WebP screenshot.'); return; }
    if (file.size > 3 * 1024 * 1024) { setError('The screenshot must be under 3 MB.'); return; }
    setError('');
    setScreenshot({ name: file.name, data: await readFile(file) });
  };

  const { state } = payment;
  const details = payment.fallbackDetails || {};

  if (state === 'SERVICE_DELIVERED') {
    return (
      <section className="card card-pad flex items-center gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-success-soft text-success-fg"><span className="material-symbols-outlined">verified</span></span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Payment confirmed</p>
          <p className="text-[12.5px] text-muted">{pkr(payment.payableAmount)} received{payment.verifiedByType === 'AI_AGENT' ? ', checked automatically' : ', checked by the business you booked'}.</p>
        </div>
      </section>
    );
  }

  if (['AWAITING_VERIFICATION', 'NEEDS_MANUAL_REVIEW'].includes(state)) {
    return (
      <section className="card card-pad flex items-center gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-info-soft text-info-fg"><Spinner /></span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Checking your payment</p>
          <p className="text-[12.5px] text-muted">{state === 'NEEDS_MANUAL_REVIEW' ? 'The business you booked is checking it. This usually takes a few minutes.' : 'We are matching your transfer of '}{state === 'AWAITING_VERIFICATION' && <b>{pkr(payment.payableAmount)}</b>}{state === 'AWAITING_VERIFICATION' ? ' with the bank alert.' : ''}</p>
        </div>
        <span className="badge badge-info">Live</span>
      </section>
    );
  }

  if (['EXPIRED', 'REJECTED'].includes(state)) {
    return (
      <section className="card card-pad grid gap-3">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-warning-soft text-warning-fg"><span className="material-symbols-outlined">{state === 'EXPIRED' ? 'timer_off' : 'block'}</span></span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{state === 'EXPIRED' ? 'The payment time ran out' : 'Payment not confirmed'}</p>
            <p className="text-[12.5px] text-muted">{state === 'EXPIRED' ? 'Get a new payment code to keep this booking. Already paid? Get a new code and add your TID below it.' : payment.rejectedReason || 'The business could not confirm this payment.'}</p>
          </div>
        </div>
        <Alert>{error}</Alert>
        <button type="button" className="btn btn-primary" disabled={busy === 'renew'} onClick={renew}>{busy === 'renew' ? <><Spinner /> Getting a new code</> : <><span className="material-symbols-outlined">qr_code_2</span>Get a new payment code</>}</button>
      </section>
    );
  }

  if (state !== 'PENDING_PAYMENT') return null;

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-fg"><span className="material-symbols-outlined">qr_code_2</span></span>
        <div className="min-w-0 flex-1">
          <h2 className="card-title">Pay to confirm your booking</h2>
          <p className="text-[12.5px] text-muted">Free Raast transfer from any bank app, JazzCash or Easypaisa. The business starts once it is confirmed.</p>
        </div>
        {countdown && <span className={`badge ${countdown.left < 5 * 60000 ? 'badge-warning' : 'badge-brand'} tabular-nums`}><span className="material-symbols-outlined text-[15px]">timer</span>{countdown.label} left</span>}
      </div>
      <div className={`grid gap-5 p-5 ${compact ? '' : 'md:grid-cols-[220px_minmax(0,1fr)]'}`}>
        <div className="grid justify-items-center gap-2">
          {payment.qrImageBase64 && <img src={payment.qrImageBase64} alt="Raast payment QR code" className="h-[200px] w-[200px] rounded-xl border border-line bg-white p-2" />}
          {payment.demoQr && <p className="max-w-[220px] text-center text-[11.5px] text-warning-fg">Test QR: bank apps will not accept it yet. Send the amount to the Raast ID or IBAN shown here instead.{import.meta.env.DEV && <span className="mt-1 block text-subtle">Developer: put a real IBAN in MERCHANT_IBAN (or your QR text in STATIC_RAAST_QR_PAYLOAD) in server/.env, restart the API and make a new booking.</span>}</p>}
        </div>
        <div className="grid content-start gap-3">
          <div className="rounded-2xl border border-brand/40 bg-brand-soft/40 px-4 py-3">
            <p className="text-[12px] font-medium text-subtle">Send exactly</p>
            <p className="text-[28px] font-bold tabular-nums tracking-tight">{pkr(payment.payableAmount)}</p>
            <p className="text-[12px] text-muted">The paisa at the end tell us the money is yours. Please do not round it.</p>
          </div>
          <dl className="divide-y divide-line rounded-2xl border border-line">
            <CopyRow label="Amount" value={Number(payment.payableAmount).toFixed(2)} mono />
            {details.raastId && details.raastId !== 'Not set yet' && <CopyRow label="Raast ID" value={details.raastId} mono />}
            <CopyRow label="IBAN" value={details.iban} mono />
            <div className="flex items-center justify-between gap-3 px-4 py-2.5"><dt className="text-[12.5px] text-subtle">Account title</dt><dd className="text-[13.5px] font-semibold">{details.accountTitle}</dd></div>
          </dl>
        </div>
      </div>
      <form onSubmit={submit} className="grid gap-3 border-t border-line bg-sunken/40 p-5">
        <p className="text-[13px] font-semibold">Already paid? Help us find it faster</p>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <input className="input" value={tid} onChange={(event) => { setTid(event.target.value.replace(/[^A-Za-z0-9\s-]/g, '').toUpperCase()); setError(''); }} placeholder="Transaction ID (TID) from your bank app" maxLength={40} aria-label="Transaction ID" />
          <button type="button" className="btn btn-secondary" onClick={() => fileInput.current?.click()}><span className="material-symbols-outlined">image</span>{screenshot ? 'Change screenshot' : 'Add screenshot'}</button>
          <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(event) => pick(event.target.files?.[0])} />
        </div>
        {screenshot && <p className="text-[12.5px] text-muted">Screenshot: {screenshot.name}</p>}
        <Alert>{error}</Alert>
        <button type="submit" className="btn btn-primary" disabled={busy === 'proof'}>{busy === 'proof' ? <><Spinner /> Sending</> : 'I have paid'}</button>
        <p className="text-[11.5px] text-subtle">Most payments are confirmed on their own within a minute of the bank alert.</p>
      </form>
    </section>
  );
}

export default RaastPaymentPanel;
