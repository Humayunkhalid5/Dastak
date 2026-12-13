// Free Raast booking payments for the Super Admin:
//   PaymentChecks - payments waiting for a person (approve / reject) and bank alerts
//                   that matched no booking (link them by hand).
//   PaymentLogs   - the permanent Payment & Fulfillment ledger with search, filters
//                   and a drawer showing the bank transcript and the customer's screenshot.
import { useCallback, useEffect, useState } from 'react';
import { DataTable, Empty, Icon, Modal, Skeleton } from './ui.jsx';

const pkr = (value) => (value == null ? '—' : `Rs. ${Number(value).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const when = (value) => (value ? new Intl.DateTimeFormat('en-PK', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—');
const STATE = {
  AWAITING_VERIFICATION: ['info', 'policy', 'Waiting for you'],
  NEEDS_MANUAL_REVIEW: ['warning', 'flag', 'Needs a person'],
  PENDING_PAYMENT: ['neutral', 'hourglass_top', 'Not paid yet'],
  EXPIRED: ['danger', 'timer_off', 'Expired'],
};
const State = ({ value }) => { const [tone, icon, label] = STATE[value] || ['neutral', 'circle', value]; return <span className={`badge badge-${tone}`}><Icon name={icon} />{label}</span>; };
const Verifier = ({ type }) => (type === 'HUMAN_ADMIN'
  ? <span className="badge badge-brand"><Icon name="person" />Human admin</span>
  : <span className="badge badge-info"><Icon name="smart_toy" />AI verifier</span>);

// The same checks the server makes, shown while the admin types.
function approveProblems(form, raast = {}) {
  const amountText = String(form.receivedAmount ?? '').trim();
  const amount = Number(amountText);
  const due = Number(raast?.payableAmount ?? raast?.baseAmount ?? 0);
  const base = Number(raast?.baseAmount ?? due);
  const tid = String(form.tid || '').trim();
  const note = String(form.note || '').trim();
  const out = {};
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(amountText) || !(amount > 0)) out.amount = 'Enter the amount as a number, like 2713.20';
  else if (amount + 0.009 < base) out.amount = `Less than the booking price of Rs. ${base.toFixed(2)}. Reject it instead`;
  else if (due && amount > due * 2 + 1) out.amount = `Far more than the Rs. ${due.toFixed(2)} due. Check the amount`;
  if (!tid) out.tid = 'Required: the TID from the bank alert or app';
  else if (!/^[A-Za-z0-9-]{5,40}$/.test(tid)) out.tid = '5 to 40 letters, numbers or dashes';
  const alertTid = raast?.transcript ? String(raast.tid || '').toUpperCase() : '';
  if (!out.tid && alertTid && tid.toUpperCase() !== alertTid) out.tid = `Does not match the bank alert TID ${alertTid}`;
  out.differs = !out.amount && due > 0 && Math.abs(amount - due) > 0.009;
  if (out.differs && note.length < 5) out.note = `The amount differs from the Rs. ${due.toFixed(2)} due. Say why you approve it`;
  // No bank alert: nothing has checked the TID, so the admin must confirm they saw the money.
  if (!raast?.transcript && !form.checkedInApp) out.checked = 'Tick this after you find the payment in the app';
  out.any = out.amount || out.tid || out.note || out.checked;
  return out;
}

function rejectProblem(form) {
  const reason = String(form.reason || '').trim();
  if (reason.length < 10 || !/\p{L}{3}/u.test(reason)) return 'Write a clear reason for the customer (at least 10 characters)';
  return '';
}

const showErr = (message) => (message ? <small style={{ color: 'rgb(var(--danger))' }}>{message}</small> : null);

function useNow(active) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!active) return undefined; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [active]);
  return now;
}

/* ------------------------------------------------------------------ checks */
export function PaymentChecks({ data, api, toast, reload }) {
  const bookings = data.bookings || [];
  const unmatched = data.unmatched || [];
  const open = data.open || [];
  const now = useNow(bookings.some((booking) => booking.raast?.state === 'AWAITING_VERIFICATION'));
  const [action, setAction] = useState(null); // { kind: 'approve' | 'reject' | 'attach', booking?, alert? }
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const [proof, setProof] = useState(null);

  const start = (kind, item) => {
    if (kind === 'approve') {
      const r = item.raast || {};
      // Prefill only what a bank alert confirmed. The customer's TID is just their claim,
      // so without an alert the admin types the TID and amount they see in the app.
      setForm(r.transcript
        ? { receivedAmount: r.receivedAmount ?? r.payableAmount ?? '', tid: r.tid || '', note: '', checkedInApp: false }
        : { receivedAmount: '', tid: '', note: '', checkedInApp: false });
    } else setForm({ reason: '', bookingId: '' });
    setAction({ kind, ...(kind === 'attach' ? { alert: item } : { booking: item }) });
  };

  const submit = async () => {
    setBusy(true);
    try {
      if (action.kind === 'approve') {
        const { entry } = await api(`/payment-checks/${action.booking._id}/approve`, { method: 'POST', body: JSON.stringify({ receivedAmount: String(form.receivedAmount).trim(), tid: String(form.tid || '').trim(), note: String(form.note || '').trim(), checkedInApp: Boolean(form.checkedInApp) }) });
        toast(`${action.booking.reference} approved. Ledger ${entry.entryId}`);
      } else if (action.kind === 'reject') {
        await api(`/payment-checks/${action.booking._id}/reject`, { method: 'POST', body: JSON.stringify({ reason: form.reason }) });
        toast(`${action.booking.reference} rejected`);
      } else {
        await api(`/payment-transcripts/${action.alert._id}/attach`, { method: 'POST', body: JSON.stringify({ bookingId: form.bookingId }) });
        toast('Bank alert linked. Check it below and approve.');
      }
      setAction(null);
      reload();
    } catch (error) { toast(error.message, 'error'); } finally { setBusy(false); }
  };

  return (
    <>
      <section className="card">
        <header className="card-header">
          <div>
            <h2>How checking works</h2>
            <p>When a bank alert or a customer's proof arrives and you are online, it waits here for you for {Math.round((data.reviewSeconds || 120) / 60)} min. If nobody decides in time, or no admin is online, the AI verifier checks it: an unused TID, the exact amount and credit wording. It never approves on a screenshot alone; anything unsure stays here as "Needs a person".</p>
          </div>
        </header>
      </section>

      <DataTable
        title="Payments to check"
        subtitle={`${bookings.length} waiting`}
        headers={['Booking', 'Customer', 'Business', 'Expected', 'Bank alert', 'Customer proof', 'State', '']}
        rows={bookings}
        searchKeys={(b) => [b.reference, b.customerName, b.company?.name, b.raast?.tid, b.raast?.proof?.tid]}
        empty="Nothing to check. New payments appear here live."
        emptyIcon="task_alt"
        renderRow={(b) => {
          const r = b.raast || {};
          const left = r.state === 'AWAITING_VERIFICATION' && r.verificationDeadlineAt ? Math.max(0, new Date(r.verificationDeadlineAt).getTime() - now) : null;
          const mismatch = r.receivedAmount != null && Number(r.receivedAmount) !== Number(r.payableAmount);
          return (
            <tr key={b._id}>
              <td className="mono">{b.reference}<small>{b.serviceSnapshot?.name}</small></td>
              <td>{b.customerName}<small>{b.customerPhone || b.customerEmail}</small></td>
              <td>{b.company?.name}</td>
              <td className="num"><b>{pkr(r.payableAmount)}</b><small>base {pkr(r.baseAmount)}</small></td>
              <td>{r.transcript ? <><b className="num" style={mismatch ? { color: 'rgb(var(--danger))' } : undefined}>{pkr(r.receivedAmount)}</b><small className="mono">{r.tid || 'no TID'} · {r.channel}</small><small>{r.senderInfo}</small></> : <span className="subtle">No alert yet</span>}</td>
              <td>{r.proof?.submittedAt ? <>{r.proof.tid ? <span className="mono">{r.proof.tid}</span> : <span className="subtle">No TID</span>}{r.proof.tid && (r.transcript ? (String(r.tid || '').toUpperCase() === r.proof.tid ? <small style={{ color: 'rgb(var(--success-fg))' }}>Matches bank alert</small> : <small style={{ color: 'rgb(var(--danger-fg))' }}>Does not match bank alert</small>) : <small style={{ color: 'rgb(var(--warning-fg))' }}>Not verified: no bank alert</small>)}{r.proof.screenshotUrl && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setProof(r.proof.screenshotUrl)}><Icon name="image" />Screenshot</button>}</> : <span className="subtle">—</span>}</td>
              <td><State value={r.state} />{left != null && <small className="num">AI takes over in {Math.floor(left / 60000)}:{String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}</small>}{r.reviewReason && <small>{r.reviewReason}</small>}{r.aiReasoning && r.state === 'NEEDS_MANUAL_REVIEW' && r.aiReasoning !== r.reviewReason && <small>AI: {r.aiReasoning}</small>}</td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <button type="button" className="btn btn-sm btn-success" onClick={() => start('approve', b)}><Icon name="check" />Approve</button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => start('reject', b)}>Reject</button>
              </td>
            </tr>
          );
        }}
      />

      <DataTable
        title="Bank alerts with no booking"
        subtitle="Usually a customer who rounded the amount. Link the alert to the right booking, then approve it above."
        headers={['Received', 'Amount', 'TID', 'From', 'Alert text', '']}
        rows={unmatched}
        searchKeys={(t) => [t.tid, t.senderInfo, t.rawTranscript, t.amount]}
        empty="Every bank alert matched a booking."
        emptyIcon="mark_email_read"
        renderRow={(t) => (
          <tr key={t._id}>
            <td className="date">{when(t.receivedAt)}</td>
            <td className="num"><b>{pkr(t.amount)}</b>{!t.isCredit && <small>not a credit</small>}</td>
            <td className="mono">{t.tid || '—'}<small>{t.channel}</small></td>
            <td>{t.senderInfo || '—'}<small>{t.source}</small></td>
            <td className="wrap" style={{ maxWidth: 360 }}>{t.rawTranscript}</td>
            <td><button type="button" className="btn btn-sm btn-secondary" disabled={!open.length} onClick={() => start('attach', t)}><Icon name="link" />Link</button></td>
          </tr>
        )}
      />

      <Modal
        open={Boolean(action)}
        onClose={() => setAction(null)}
        title={action?.kind === 'approve' ? `Approve ${action.booking.reference}?` : action?.kind === 'reject' ? `Reject ${action?.booking.reference}?` : 'Link bank alert'}
        description={action?.kind === 'approve' ? 'Approve only after you see the money in the bank or wallet app. This writes a permanent ledger entry and lets the business start.' : action?.kind === 'reject' ? 'The customer is told and can get a new payment code. The business is told not to start.' : `${pkr(action?.alert?.amount)} · ${action?.alert?.tid || 'no TID'}`}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setAction(null)}>Cancel</button>
          <button type="button" className={`btn ${action?.kind === 'reject' ? 'btn-danger' : 'btn-success'}`}
            disabled={busy || (action?.kind === 'reject' && Boolean(rejectProblem(form))) || (action?.kind === 'approve' && Boolean(approveProblems(form, action.booking.raast).any)) || (action?.kind === 'attach' && !form.bookingId)}
            onClick={submit}>{busy ? 'Working…' : action?.kind === 'approve' ? 'Approve payment' : action?.kind === 'reject' ? 'Reject payment' : 'Link alert'}</button>
        </>}
      >
        {action?.kind === 'approve' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <p className="subtle" style={{ margin: 0 }}>Amount due: <b className="num">{pkr(action.booking.raast?.payableAmount)}</b></p>
            {!action.booking.raast?.transcript && (
              <div style={{ padding: 12, borderRadius: 12, border: '1px solid rgb(var(--danger-line))', background: 'rgb(var(--danger-soft))', fontSize: 13 }}>
                <b style={{ color: 'rgb(var(--danger-fg))' }}>Not verified: no bank alert has arrived for this payment.</b>
                <p style={{ margin: '4px 0 0' }}>{action.booking.raast?.proof?.tid ? <>The customer typed TID <span className="mono">{action.booking.raast.proof.tid}</span>, but nothing has checked it. Anyone can type any number.</> : 'The customer has not given a TID.'} Open the Easypaisa or bank app, find this payment, and type the TID and amount you see <b>there</b>. If you cannot find it, reject the payment.</p>
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 8 }}>
                  <input type="checkbox" checked={Boolean(form.checkedInApp)} onChange={(event) => setForm({ ...form, checkedInApp: event.target.checked })} />
                  <span>I found this payment in the account app and the money has arrived.</span>
                </label>
              </div>
            )}
            <label className="field"><span className="label">Amount received (Rs.)</span><input className="input" inputMode="decimal" value={form.receivedAmount} onChange={(event) => setForm({ ...form, receivedAmount: event.target.value.replace(/[^\d.]/g, '').slice(0, 11) })} />{showErr(approveProblems(form, action.booking.raast).amount)}</label>
            <label className="field"><span className="label">Transaction ID (TID)</span><input className="input mono" value={form.tid} maxLength={40} onChange={(event) => setForm({ ...form, tid: event.target.value.replace(/[^A-Za-z0-9-]/g, '') })} placeholder={action.booking.raast?.transcript ? 'From the bank alert' : 'Type the TID you see in the app'} />{showErr(approveProblems(form, action.booking.raast).tid)}</label>
            <label className="field"><span className="label">{approveProblems(form, action.booking.raast).differs ? 'Note (required: why approve a different amount?)' : 'Note (optional)'}</span><input className="input" value={form.note} maxLength={300} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="e.g. Checked in the HBL app" />{showErr(approveProblems(form, action.booking.raast).note)}</label>
            {action.booking.raast?.transcript?.rawTranscript && <pre className="transcript">{action.booking.raast.transcript.rawTranscript}</pre>}
          </div>
        )}
        {action?.kind === 'reject' && (
          <label className="field"><span className="label">Reason the customer will see</span><textarea className="textarea" value={form.reason} maxLength={300} onChange={(event) => setForm({ ...form, reason: event.target.value })} placeholder="e.g. No money arrived for this amount" />{showErr(rejectProblem(form))}</label>
        )}
        {action?.kind === 'attach' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <pre className="transcript">{action.alert.rawTranscript}</pre>
            <label className="field"><span className="label">Booking</span>
              <select className="input" value={form.bookingId} onChange={(event) => setForm({ ...form, bookingId: event.target.value })}>
                <option value="">Choose the booking this money is for…</option>
                {open.map((b) => <option key={b._id} value={b._id}>{b.reference} · {b.customerName} · {pkr(b.raast?.payableAmount)}{b.raast?.state === 'EXPIRED' ? ' (expired)' : ''}</option>)}
              </select>
            </label>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(proof)} onClose={() => setProof(null)} wide title="Customer's payment screenshot">
        {proof && <div className="doc-frame" style={{ display: 'grid', placeItems: 'center', padding: 12 }}><img src={proof} alt="Payment screenshot" style={{ maxWidth: '100%' }} /></div>}
      </Modal>
    </>
  );
}

/* ------------------------------------------------------------------ logs */
export function PaymentLogs({ data, api, toast, tick }) {
  const [q, setQ] = useState('');
  const [verifiedBy, setVerifiedBy] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(data);
  const [loading, setLoading] = useState(false);
  const [entry, setEntry] = useState(null);

  const fetchPage = useCallback(async () => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (verifiedBy) params.set('verifiedBy', verifiedBy);
    if (page > 1) params.set('page', String(page));
    setLoading(true);
    try { setResult(await api(`/payment-ledger${params.size ? `?${params}` : ''}`)); } catch (error) { toast(error.message, 'error'); } finally { setLoading(false); }
  }, [api, toast, q, verifiedBy, page]);

  // Search as you type (debounced); live events refresh the page you are on.
  useEffect(() => { const timer = setTimeout(fetchPage, 250); return () => clearTimeout(timer); }, [fetchPage, tick]);

  const open = async (id) => {
    setEntry({ loading: true });
    try { setEntry((await api(`/payment-ledger/${id}`)).entry); } catch (error) { setEntry(null); toast(error.message, 'error'); }
  };

  const totals = Object.fromEntries((result?.totals || []).map((row) => [row._id, row]));
  const all = (result?.totals || []).reduce((sum, row) => ({ count: sum.count + row.count, amount: sum.amount + row.amount }), { count: 0, amount: 0 });
  const entries = result?.entries || [];

  return (
    <>
      <div className="metrics" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <div className="card metric" style={{ border: '1px solid rgb(var(--line))' }}><span className="metric-top">Received<span className="metric-icon tone-success"><Icon name="account_balance" fill /></span></span><span><b>{pkr(all.amount)}</b><small style={{ display: 'block', marginTop: 4 }}>{all.count} payments{q || verifiedBy ? ' (filtered)' : ''}</small></span></div>
        <div className="card metric" style={{ border: '1px solid rgb(var(--line))' }}><span className="metric-top">Human admin<span className="metric-icon tone-brand"><Icon name="person" fill /></span></span><span><b>{totals.HUMAN_ADMIN?.count || 0}</b><small style={{ display: 'block', marginTop: 4 }}>Approved by a Super Admin</small></span></div>
        <div className="card metric" style={{ border: '1px solid rgb(var(--line))' }}><span className="metric-top">AI verifier<span className="metric-icon tone-info"><Icon name="smart_toy" fill /></span></span><span><b>{totals.AI_AGENT?.count || 0}</b><small style={{ display: 'block', marginTop: 4 }}>Approved automatically</small></span></div>
      </div>

      <section className="card">
        <header className="card-header">
          <div><h2>Payment &amp; Fulfillment Logs</h2><p>Permanent record of every verified payment. Entries cannot be edited or deleted.</p></div>
          <div className="actions" style={{ flexWrap: 'wrap' }}>
            <label className="search"><Icon name="search" /><input className="input" value={q} onChange={(event) => { setQ(event.target.value); setPage(1); }} placeholder="Booking, TID, customer or business" aria-label="Search the ledger" /></label>
            <select className="input" value={verifiedBy} onChange={(event) => { setVerifiedBy(event.target.value); setPage(1); }} aria-label="Verified by" style={{ width: 'auto' }}>
              <option value="">Everyone</option>
              <option value="HUMAN_ADMIN">Human admin</option>
              <option value="AI_AGENT">AI verifier</option>
            </select>
          </div>
        </header>
        {loading && !entries.length ? <div className="card-body" style={{ display: 'grid', gap: 12 }}>{[0, 1, 2, 3].map((key) => <Skeleton key={key} height={18} />)}</div> : entries.length ? (
          <div className="table-wrap"><table>
            <thead><tr><th>Entry</th><th>Booking</th><th>Customer</th><th>Business</th><th>Received</th><th>TID</th><th>Verified by</th></tr></thead>
            <tbody>{entries.map((row) => (
              <tr key={row._id} onClick={() => open(row._id)} style={{ cursor: 'pointer' }} title="Open the full record">
                <td className="mono">{row.entryId}<small>{when(row.verifiedAt || row.createdAt)}</small></td>
                <td className="mono">{row.bookingReference}<small>{row.serviceName}</small></td>
                <td>{row.customerName}<small>{String(row.customerContact || '').split(' · ')[0]}</small></td>
                <td>{row.companyName}</td>
                <td className="num"><b>{pkr(row.receivedAmount)}</b><small>{row.paymentChannel === 'UNKNOWN' ? 'Checked by hand' : row.paymentChannel}</small></td>
                <td className="mono">{row.tid || '—'}</td>
                <td><Verifier type={row.verifiedByType} />{row.aiConfidenceScore != null && <small className="num">confidence {Math.round(row.aiConfidenceScore * 100)}%</small>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty icon={q || verifiedBy ? 'search_off' : 'receipt_long'} title={q || verifiedBy ? 'No matches' : 'No verified payments yet'} />}
        {(result?.pages || 1) > 1 && (
          <div className="more" style={{ display: 'flex', gap: 8, justifyContent: 'center', alignItems: 'center' }}>
            <button type="button" className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="subtle">Page {page} of {result.pages}</span>
            <button type="button" className="btn btn-secondary btn-sm" disabled={page >= result.pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </section>

      <Modal open={Boolean(entry)} onClose={() => setEntry(null)} wide title={entry?.entryId || 'Ledger entry'} description={entry?.bookingReference ? `${entry.bookingReference} · ${entry.serviceName}` : ''}>
        {entry?.loading ? <Skeleton height={120} /> : entry && (
          <div style={{ display: 'grid', gap: 16 }}>
            <dl className="facts" style={{ border: '1px solid rgb(var(--line))', borderRadius: 12, overflow: 'hidden' }}>
              <div><dt>Received</dt><dd>{pkr(entry.receivedAmount)}</dd></div>
              <div><dt>Asked for</dt><dd>{pkr(entry.payableAmount)}</dd></div>
              <div><dt>Service price</dt><dd>{pkr(entry.baseAmount)}</dd></div>
              <div><dt>TID</dt><dd className="mono">{entry.tid || '—'}</dd></div>
              <div><dt>Channel</dt><dd>{entry.paymentChannel}</dd></div>
              <div><dt>Sender</dt><dd style={{ fontSize: 13 }}>{entry.senderAccountInfo || '—'}</dd></div>
              <div><dt>Customer</dt><dd style={{ fontSize: 13 }}>{entry.customerName}<br /><span className="subtle">{entry.customerContact}</span></dd></div>
              <div><dt>Business</dt><dd style={{ fontSize: 13 }}>{entry.companyName}</dd></div>
              <div><dt>Service status</dt><dd style={{ fontSize: 13 }}>{entry.serviceStatus}</dd></div>
            </dl>
            <div>
              <p className="label">Verified by</p>
              <p style={{ margin: '6px 0 0', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><Verifier type={entry.verifiedByType} /><span>{entry.verifiedBy}</span><span className="subtle">{when(entry.verifiedAt)}</span></p>
              {entry.aiReasoning && <p className="subtle" style={{ margin: '6px 0 0', fontSize: 13 }}>{entry.aiConfidenceScore != null ? `Confidence ${Math.round(entry.aiConfidenceScore * 100)}%. ` : ''}{entry.aiReasoning}</p>}
            </div>
            <div>
              <p className="label">Bank / wallet alert (verbatim)</p>
              <pre className="transcript">{entry.paymentReceivedTranscript || 'No bank alert. Approved by a Super Admin from the bank app.'}</pre>
            </div>
            {(entry.userProofTid || entry.userProofUrl) && (
              <div>
                <p className="label">Customer proof{entry.userProofTid ? ` · TID ${entry.userProofTid}` : ''}</p>
                {entry.userProofUrl && <img src={entry.userProofUrl} alt="Customer payment screenshot" style={{ marginTop: 8, maxWidth: '100%', maxHeight: 420, borderRadius: 12, border: '1px solid rgb(var(--line))' }} />}
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
