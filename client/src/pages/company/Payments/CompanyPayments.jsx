// Raast payments for this business's own bookings. The business approves or rejects
// each payment; on approval a permanent receipt (ledger row) goes to the Super Admin.
import { useEffect, useState } from 'react';
import api from '../../../services/api';
import { useLiveQuery } from '../../../hooks/useLiveQuery';
import { usePageChrome } from '../../../hooks/usePageChrome';
import { useFeedback } from '../../../hooks/useFeedback';
import { Alert, EmptyState, Modal, SkeletonRows, Spinner } from '../../../components/ui';

const pkr = (value) => (value == null ? '—' : `Rs. ${Number(value).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const when = (value) => (value ? new Date(value).toLocaleString('en-PK', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

// Same rules as server/src/payments/tid.js (keep the two in step).
const normalizeTid = (value) => String(value ?? '').trim().replace(/\s+/g, '').toUpperCase();
function isSimpleSequence(text) {
  if (!/^\d+$/.test(text) || text.length < 3) return false;
  const steps = new Set();
  for (let i = 1; i < text.length; i += 1) steps.add((Number(text[i]) - Number(text[i - 1]) + 10) % 10);
  return steps.size === 1 && (steps.has(1) || steps.has(9));
}
function tidProblem(value) {
  const tid = normalizeTid(value);
  if (!tid) return 'Required: the TID from the bank alert or app';
  if (tid.length < 6 || tid.length > 35) return 'A TID is 6 to 35 characters long';
  if (!/^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(tid)) return 'Only letters, numbers and single dashes';
  if (tid.replace(/\D/g, '').length < 4) return 'A real TID has at least 4 numbers in it';
  const plain = tid.replace(/-/g, '');
  if (/^(.)\1+$/.test(plain)) return 'This does not look like a real TID (every character is the same)';
  if (isSimpleSequence(plain)) return 'This does not look like a real TID (a simple number sequence)';
  return '';
}

// The same checks the server makes, shown while typing.
function approveProblems(form, raast = {}) {
  const amountText = String(form.receivedAmount ?? '').trim();
  const amount = Number(amountText);
  const due = Number(raast?.payableAmount ?? raast?.baseAmount ?? 0);
  const base = Number(raast?.baseAmount ?? due);
  const tid = normalizeTid(form.tid);
  const note = String(form.note || '').trim();
  const out = {};
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(amountText) || !(amount > 0)) out.amount = 'Enter the amount as a number, like 2713.20';
  else if (amount + 0.009 < base) out.amount = `Less than the booking price of Rs. ${base.toFixed(2)}. Reject it instead`;
  else if (due && amount > due * 2 + 1) out.amount = `Far more than the Rs. ${due.toFixed(2)} due. Check the amount`;
  out.tid = tidProblem(tid) || undefined;
  const alertTid = raast?.transcript ? normalizeTid(raast.tid) : '';
  const proofTid = !alertTid ? normalizeTid(raast?.proof?.tid) : '';
  if (!out.tid && alertTid && tid !== alertTid) out.tid = `Does not match the bank alert TID ${alertTid}`;
  if (!out.tid && proofTid && tid !== proofTid) out.tid = `Does not match the TID the customer submitted (${proofTid})`;
  if (!out.tid && form.tidTaken && form.tidTaken.tid === tid) out.tid = form.tidTaken.message;
  out.differs = !out.amount && due > 0 && Math.abs(amount - due) > 0.009;
  if (out.differs && note.length < 5) out.note = `The amount differs from the Rs. ${due.toFixed(2)} due. Say why you approve it`;
  if (!raast?.transcript && !form.checkedInApp) out.checked = 'Tick this after you find the payment';
  out.any = out.amount || out.tid || out.note || out.checked || (form.tidChecking && 'checking');
  return out;
}

function rejectProblem(reason) {
  const text = String(reason || '').trim();
  if (text.length < 10 || !/\p{L}{3}/u.test(text)) return 'Write a clear reason for the customer (at least 10 characters)';
  return '';
}

const Err = ({ children }) => (children ? <small className="text-[12px] text-danger-fg">{children}</small> : null);

const STATE = {
  AWAITING_VERIFICATION: ['badge-info', 'Waiting for you'],
  NEEDS_MANUAL_REVIEW: ['badge-warning', 'Needs a person'],
};

export default function CompanyPayments() {
  usePageChrome({ title: 'Payments', subtitle: 'Approve or reject what your customers paid. Each approval sends a receipt to Dastak.' });
  const { toast } = useFeedback();
  const { data, error, loading, refresh } = useLiveQuery('/company/payment-checks', { events: ['payment:event'] });
  const [action, setAction] = useState(null); // { kind: 'approve' | 'reject', booking }
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const [proof, setProof] = useState(null);

  const start = (kind, booking) => {
    const r = booking.raast || {};
    // Prefill only what a bank alert confirmed. The customer's TID is just their claim.
    if (kind === 'approve') setForm(r.transcript ? { receivedAmount: String(r.receivedAmount ?? r.payableAmount ?? ''), tid: r.tid || '', note: '', checkedInApp: false } : { receivedAmount: '', tid: '', note: '', checkedInApp: false });
    else setForm({ reason: '' });
    setAction({ kind, booking });
  };

  // Ask the server whether this TID is already used on another payment, shortly after typing stops.
  const [lookup, setLookup] = useState({ tid: '', message: '' });
  const approvingId = action?.kind === 'approve' ? action.booking._id : null;
  const typedTid = approvingId ? normalizeTid(form.tid) : '';
  const shouldCheck = Boolean(approvingId && typedTid && !tidProblem(typedTid));
  useEffect(() => {
    if (!shouldCheck) return undefined;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const result = await api.get(`/company/payment-checks/${approvingId}/tid-check?tid=${encodeURIComponent(typedTid)}`, { noCache: true });
        if (live) setLookup({ tid: typedTid, message: result.ok ? '' : result.message });
      } catch { if (live) setLookup({ tid: typedTid, message: '' }); } // the server checks again on approve
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [shouldCheck, approvingId, typedTid]);
  const tidChecking = shouldCheck && lookup.tid !== typedTid;
  const tidTaken = shouldCheck && lookup.tid === typedTid && lookup.message ? { tid: typedTid, message: lookup.message } : null;

  const submit = async () => {
    setBusy(true);
    try {
      if (action.kind === 'approve') {
        const { entry } = await api.post(`/company/payment-checks/${action.booking._id}/approve`, { receivedAmount: String(form.receivedAmount).trim(), tid: normalizeTid(form.tid), note: String(form.note || '').trim(), checkedInApp: Boolean(form.checkedInApp) });
        toast.success(`${action.booking.reference} approved. Receipt ${entry.entryId} sent to Dastak.`);
      } else {
        await api.post(`/company/payment-checks/${action.booking._id}/reject`, { reason: form.reason });
        toast.success(`${action.booking.reference} rejected. The customer was told.`);
      }
      setAction(null);
      refresh();
    } catch (requestError) { toast.error(requestError.message); } finally { setBusy(false); }
  };

  if (loading && !data) return <div className="card card-pad"><SkeletonRows rows={5} /></div>;
  if (error && !data) return <div className="card"><EmptyState icon="lock" title="Payments are for the owner and managers">{error.message}</EmptyState></div>;

  const bookings = data?.bookings || [];
  const recent = data?.recent || [];
  const problems = action?.kind === 'approve' ? approveProblems({ ...form, tidChecking, tidTaken }, action.booking.raast) : {};
  const minutes = Math.round((data?.reviewSeconds || 120) / 60);

  return (
    <div className="grid gap-6">
      <Alert tone="info" icon="info">When a customer pays and you have the workspace open, the payment waits here for you for {minutes} min. If nobody approves it in time, or nobody from your team is online, the AI verifier checks it (new TID, exact amount, bank credit). Anything unsure stays here for you.</Alert>

      <section className="card overflow-hidden">
        <div className="card-header"><h2 className="card-title">Payments to check <span className="text-muted">({bookings.length})</span></h2></div>
        {bookings.length ? (
          <div className="overflow-x-auto"><table className="table min-w-[860px]">
            <thead><tr><th>Booking</th><th>Customer</th><th className="text-right">Expected</th><th>Bank alert</th><th>Customer proof</th><th>State</th><th /></tr></thead>
            <tbody>{bookings.map((b) => {
              const r = b.raast || {};
              const [tone, label] = STATE[r.state] || ['badge-neutral', r.state];
              return (
                <tr key={b._id}>
                  <td><span className="font-mono text-[12px]">{b.reference}</span><p className="text-[12px] text-subtle">{b.serviceSnapshot?.name}</p></td>
                  <td>{b.customerName}<p className="text-[12px] text-subtle">{b.customerPhone || b.customerEmail}</p></td>
                  <td className="text-right tabular-nums"><b>{pkr(r.payableAmount)}</b><p className="text-[12px] text-subtle">price {pkr(r.baseAmount)}</p></td>
                  <td>{r.transcript ? <><b className="tabular-nums">{pkr(r.receivedAmount)}</b><p className="font-mono text-[12px] text-subtle">{r.tid || 'no TID'} · {r.channel}</p></> : <span className="text-subtle">No alert yet</span>}</td>
                  <td>{r.proof?.submittedAt ? <>{r.proof.tid ? <span className="font-mono text-[12px]">{r.proof.tid}</span> : <span className="text-subtle">No TID</span>}{r.proof.screenshotUrl && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setProof(r.proof.screenshotUrl)}><span className="material-symbols-outlined">image</span>Screenshot</button>}</> : <span className="text-subtle">—</span>}</td>
                  <td><span className={`badge ${tone}`}>{label}</span>{r.reviewReason && <p className="mt-1 max-w-[220px] text-[12px] text-subtle">{r.reviewReason}</p>}</td>
                  <td className="whitespace-nowrap text-right">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => start('approve', b)}><span className="material-symbols-outlined">check</span>Approve</button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => start('reject', b)}>Reject</button>
                  </td>
                </tr>
              );
            })}</tbody>
          </table></div>
        ) : <EmptyState icon="task_alt" title="Nothing to check">New payments from your customers appear here live.</EmptyState>}
      </section>

      <section className="card overflow-hidden">
        <div className="card-header"><h2 className="card-title">Recent receipts</h2></div>
        {recent.length ? (
          <div className="overflow-x-auto"><table className="table min-w-[680px]">
            <thead><tr><th>Date</th><th>Receipt</th><th>Booking</th><th>Customer</th><th>TID</th><th className="text-right">Received</th><th>Approved by</th></tr></thead>
            <tbody>{recent.map((row) => (
              <tr key={row._id}>
                <td className="whitespace-nowrap text-muted">{when(row.verifiedAt || row.createdAt)}</td>
                <td className="font-mono text-[12px]">{row.entryId}</td>
                <td><span className="font-mono text-[12px]">{row.bookingReference}</span><p className="text-[12px] text-subtle">{row.serviceName}</p></td>
                <td>{row.customerName}</td>
                <td className="font-mono text-[12px]">{row.tid || '—'}</td>
                <td className="text-right font-semibold tabular-nums">{pkr(row.receivedAmount)}</td>
                <td>{row.verifiedByType === 'AI_AGENT' ? 'AI verifier' : row.verifiedByType === 'COMPANY' ? 'Your team' : 'Dastak'}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <EmptyState icon="receipt_long" title="No receipts yet">Every payment you approve is listed here and sent to Dastak.</EmptyState>}
      </section>

      <Modal
        open={Boolean(action)}
        onClose={() => setAction(null)}
        title={action ? `${action.kind === 'approve' ? 'Approve' : 'Reject'} ${action.booking.reference}?` : ''}
        description={action?.kind === 'approve' ? 'Approve only after you are sure the money arrived. This writes a permanent receipt, sends it to Dastak, and unlocks the job.' : 'The customer is told and can pay again with a new code.'}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setAction(null)}>Cancel</button>
          <button type="button" className={`btn ${action?.kind === 'reject' ? 'btn-danger' : 'btn-primary'}`} disabled={busy || (action?.kind === 'reject' ? Boolean(rejectProblem(form.reason)) : Boolean(problems.any))} onClick={submit}>
            {busy ? <><Spinner /> Working</> : action?.kind === 'reject' ? 'Reject payment' : 'Approve payment'}
          </button>
        </>}
      >
        {action?.kind === 'approve' && (
          <div className="grid gap-3">
            <p className="text-[13px] text-muted">Amount due: <b className="tabular-nums text-ink">{pkr(action.booking.raast?.payableAmount)}</b></p>
            {!action.booking.raast?.transcript && (
              <div className="rounded-xl border border-danger/30 bg-danger-soft p-3 text-[13px]">
                <b className="text-danger-fg">Not verified: no bank alert has arrived for this payment.</b>
                <p className="mt-1">{action.booking.raast?.proof?.tid ? <>The customer typed TID <span className="font-mono">{action.booking.raast.proof.tid}</span>, but nothing has checked it yet.</> : 'The customer has not given a TID.'} Find this payment first, then type the TID and amount you see there. If you cannot find it, reject the payment.</p>
                <label className="mt-2 flex items-start gap-2">
                  <input type="checkbox" checked={Boolean(form.checkedInApp)} onChange={(event) => setForm({ ...form, checkedInApp: event.target.checked })} />
                  <span>I found this payment and the money has arrived.</span>
                </label>
              </div>
            )}
            <label className="grid gap-1.5 text-[13px] font-medium">Amount received (Rs.)
              <input className="input" inputMode="decimal" value={form.receivedAmount} onChange={(event) => setForm({ ...form, receivedAmount: event.target.value.replace(/[^\d.]/g, '').slice(0, 11) })} />
              <Err>{problems.amount}</Err>
            </label>
            <label className="grid gap-1.5 text-[13px] font-medium">Transaction ID (TID)
              <input className="input font-mono" value={form.tid} maxLength={40} onChange={(event) => setForm({ ...form, tid: event.target.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase() })} placeholder={action.booking.raast?.transcript ? 'From the bank alert' : 'Type the TID you see'} />
              <Err>{problems.tid}</Err>
              {tidChecking && <small className="text-[12px] text-subtle">Checking this TID…</small>}
            </label>
            <label className="grid gap-1.5 text-[13px] font-medium">{problems.differs ? 'Note (required: why approve a different amount?)' : 'Note (optional)'}
              <input className="input" value={form.note} maxLength={300} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="e.g. Checked in the bank app" />
              <Err>{problems.note}</Err>
            </label>
            {action.booking.raast?.transcript?.rawTranscript && <pre className="whitespace-pre-wrap rounded-xl bg-sunken p-3 text-[12px]">{action.booking.raast.transcript.rawTranscript}</pre>}
          </div>
        )}
        {action?.kind === 'reject' && (
          <label className="grid gap-1.5 text-[13px] font-medium">Reason the customer will see
            <textarea className="input min-h-[90px]" value={form.reason} maxLength={300} onChange={(event) => setForm({ ...form, reason: event.target.value })} placeholder="e.g. No money arrived for this amount" />
            <Err>{form.reason ? rejectProblem(form.reason) : ''}</Err>
          </label>
        )}
      </Modal>

      <Modal open={Boolean(proof)} onClose={() => setProof(null)} size="lg" title="Customer's payment screenshot">
        {proof && <img src={proof} alt="Payment screenshot" className="mx-auto max-h-[70vh] max-w-full rounded-xl" />}
      </Modal>
    </div>
  );
}
