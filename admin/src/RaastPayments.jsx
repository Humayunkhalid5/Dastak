// Free Raast booking payments for the Super Admin:
//   PaymentChecks - read-only: payments waiting at each business (the business the
//                   customer booked with approves them) and bank alerts that matched
//                   no booking (link them by hand).
//   PaymentLogs   - the permanent Payment & Fulfillment ledger with search, filters
//                   and a drawer showing the bank transcript and the customer's screenshot.
import { useCallback, useEffect, useState } from 'react';
import { DataTable, Empty, Icon, Modal, Skeleton } from './ui.jsx';

const pkr = (value) => (value == null ? '—' : `Rs. ${Number(value).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const when = (value) => (value ? new Intl.DateTimeFormat('en-PK', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—');
const STATE = {
  AWAITING_VERIFICATION: ['info', 'policy', 'Waiting for the business'],
  NEEDS_MANUAL_REVIEW: ['warning', 'flag', 'Needs a person'],
  PENDING_PAYMENT: ['neutral', 'hourglass_top', 'Not paid yet'],
  EXPIRED: ['danger', 'timer_off', 'Expired'],
};
const State = ({ value }) => { const [tone, icon, label] = STATE[value] || ['neutral', 'circle', value]; return <span className={`badge badge-${tone}`}><Icon name={icon} />{label}</span>; };
const Verifier = ({ type }) => (type === 'AI_AGENT'
  ? <span className="badge badge-info"><Icon name="smart_toy" />AI verifier</span>
  : type === 'COMPANY'
    ? <span className="badge badge-brand"><Icon name="storefront" />Business</span>
    : <span className="badge badge-neutral"><Icon name="person" />Super Admin (old)</span>);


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
  const [linking, setLinking] = useState(null); // the unmatched bank alert being linked
  const [bookingId, setBookingId] = useState('');
  const [busy, setBusy] = useState(false);
  const [proof, setProof] = useState(null);

  const link = async () => {
    setBusy(true);
    try {
      await api(`/payment-transcripts/${linking._id}/attach`, { method: 'POST', body: JSON.stringify({ bookingId }) });
      toast('Bank alert linked. The business can now check it and approve.');
      setLinking(null);
      reload();
    } catch (error) { toast(error.message, 'error'); } finally { setBusy(false); }
  };

  return (
    <>
      <section className="card">
        <header className="card-header">
          <div>
            <h2>How checking works</h2>
            <p>Each payment is approved or rejected by the business the customer booked with, in its own portal. If nobody from that business is online, or nobody decides within {Math.round((data.reviewSeconds || 120) / 60)} min, the AI verifier checks it (unused TID, exact amount, credit wording). Every approval sends a permanent receipt to Payment logs. This page is read-only: you can see what is waiting, and link bank alerts that matched no booking.</p>
          </div>
        </header>
      </section>

      <DataTable
        title="Waiting at the business"
        subtitle={`${bookings.length} waiting`}
        headers={['Booking', 'Customer', 'Business', 'Expected', 'Bank alert', 'Customer proof', 'State']}
        rows={bookings}
        searchKeys={(b) => [b.reference, b.customerName, b.company?.name, b.raast?.tid, b.raast?.proof?.tid]}
        empty="Nothing waiting. New payments appear here live."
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
              <td>{r.proof?.submittedAt ? <>{r.proof.tid ? <span className="mono">{r.proof.tid}</span> : <span className="subtle">No TID</span>}{r.proof.screenshotUrl && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setProof(r.proof.screenshotUrl)}><Icon name="image" />Screenshot</button>}</> : <span className="subtle">—</span>}</td>
              <td><State value={r.state} />{left != null && <small className="num">AI takes over in {Math.floor(left / 60000)}:{String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}</small>}{r.reviewReason && <small>{r.reviewReason}</small>}</td>
            </tr>
          );
        }}
      />

      <DataTable
        title="Bank alerts with no booking"
        subtitle="Usually a customer who rounded the amount. Link the alert to the right booking; that business then approves it."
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
            <td><button type="button" className="btn btn-sm btn-secondary" disabled={!open.length} onClick={() => { setBookingId(''); setLinking(t); }}><Icon name="link" />Link</button></td>
          </tr>
        )}
      />

      <Modal
        open={Boolean(linking)}
        onClose={() => setLinking(null)}
        title="Link bank alert"
        description={`${pkr(linking?.amount)} · ${linking?.tid || 'no TID'}`}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setLinking(null)}>Cancel</button>
          <button type="button" className="btn btn-success" disabled={busy || !bookingId} onClick={link}>{busy ? 'Working…' : 'Link alert'}</button>
        </>}
      >
        {linking && (
          <div style={{ display: 'grid', gap: 12 }}>
            <pre className="transcript">{linking.rawTranscript}</pre>
            <label className="field"><span className="label">Booking</span>
              <select className="input" value={bookingId} onChange={(event) => setBookingId(event.target.value)}>
                <option value="">Choose the booking this money is for…</option>
                {open.map((b) => <option key={b._id} value={b._id}>{b.reference} · {b.customerName} · {b.company?.name} · {pkr(b.raast?.payableAmount)}{b.raast?.state === 'EXPIRED' ? ' (expired)' : ''}</option>)}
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
        <div className="card metric" style={{ border: '1px solid rgb(var(--line))' }}><span className="metric-top">Business<span className="metric-icon tone-brand"><Icon name="storefront" fill /></span></span><span><b>{totals.COMPANY?.count || 0}</b><small style={{ display: 'block', marginTop: 4 }}>Approved by the business</small></span></div>
        <div className="card metric" style={{ border: '1px solid rgb(var(--line))' }}><span className="metric-top">AI verifier<span className="metric-icon tone-info"><Icon name="smart_toy" fill /></span></span><span><b>{totals.AI_AGENT?.count || 0}</b><small style={{ display: 'block', marginTop: 4 }}>Approved automatically</small></span></div>
      </div>

      <section className="card">
        <header className="card-header">
          <div><h2>Payment &amp; Fulfillment Logs</h2><p>Receipts of every verified payment, sent here when the business (or the AI verifier) approves it. Read-only: entries cannot be edited or deleted.</p></div>
          <div className="actions" style={{ flexWrap: 'wrap' }}>
            <label className="search"><Icon name="search" /><input className="input" value={q} onChange={(event) => { setQ(event.target.value); setPage(1); }} placeholder="Booking, TID, customer or business" aria-label="Search the ledger" /></label>
            <select className="input" value={verifiedBy} onChange={(event) => { setVerifiedBy(event.target.value); setPage(1); }} aria-label="Verified by" style={{ width: 'auto' }}>
              <option value="">Everyone</option>
              <option value="COMPANY">Business</option>
              <option value="HUMAN_ADMIN">Super Admin (old)</option>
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
              <pre className="transcript">{entry.paymentReceivedTranscript || 'No bank alert. Approved by the business.'}</pre>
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
