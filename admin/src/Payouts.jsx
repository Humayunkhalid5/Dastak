// Business payouts for the Super Admin: what each business is owed from verified
// customer payments, the platform commission, and a permanent record of every
// payout sent by Easypaisa, JazzCash or bank (mistakes are reversed, never edited).
import { useState } from 'react';
import { DataTable, Icon, Modal } from './ui.jsx';

const pkr = (value) => `PKR ${Number(value || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (value) => (value ? new Intl.DateTimeFormat('en-PK', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—');
const METHODS = [['easypaisa', 'Easypaisa'], ['jazzcash', 'JazzCash'], ['bank', 'Bank transfer'], ['raast', 'Raast'], ['cash', 'Cash'], ['other', 'Other']];
const label = (method) => (METHODS.find(([value]) => value === method) || [method, method])[1];

function Stat({ icon, label: title, value, hint, tone }) {
  return (
    <div className="card metric" style={{ border: '1px solid rgb(var(--line))' }}>
      <span className="metric-top">{title}<span className={`metric-icon tone-${tone}`}><Icon name={icon} fill /></span></span>
      <span><b>{value}</b><small style={{ display: 'block', marginTop: 4 }}>{hint}</small></span>
    </div>
  );
}

export default function Payouts({ data, api, toast, reload }) {
  const totals = data.totals || {};
  const [action, setAction] = useState(null); // { kind: 'pay' | 'reverse' | 'commission', business?, entry? }
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);

  const open = (kind, item) => {
    if (kind === 'pay') setForm({ amount: item.due > 0 ? item.due.toFixed(2) : '', method: item.payoutAccount?.method || 'easypaisa', reference: '', note: '' });
    else if (kind === 'reverse') setForm({ note: '' });
    else setForm({ commissionPercent: String(data.commissionPercent ?? 0) });
    setAction({ kind, ...(kind === 'pay' ? { business: item } : kind === 'reverse' ? { entry: item } : {}) });
  };

  const submit = async () => {
    setBusy(true);
    try {
      if (action.kind === 'pay') {
        const { entry } = await api('/payouts', { method: 'POST', body: JSON.stringify({ companyId: action.business.companyId, amount: Number(form.amount), method: form.method, reference: form.reference, note: form.note }) });
        toast(`${pkr(entry.amount)} to ${action.business.name} recorded (${entry.entryId})`);
      } else if (action.kind === 'reverse') {
        await api('/payouts', { method: 'POST', body: JSON.stringify({ companyId: String(action.entry.company), reverses: action.entry.entryId, note: form.note }) });
        toast(`${action.entry.entryId} reversed`);
      } else {
        const { commissionPercent } = await api('/payouts/settings', { method: 'PUT', body: JSON.stringify({ commissionPercent: Number(form.commissionPercent) }) });
        toast(`Commission set to ${commissionPercent}% for new payments`);
      }
      setAction(null);
      reload();
    } catch (error) { toast(error.message, 'error'); } finally { setBusy(false); }
  };

  const reversed = new Set((data.payouts || []).map((row) => row.reverses).filter(Boolean));
  return (
    <>
      <div className="metrics" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
        <Stat icon="account_balance" label="Received from customers" value={pkr(totals.received)} hint="Verified Raast payments" tone="success" />
        <Stat icon="percent" label="Dastak commission" value={pkr(totals.commission)} hint={`${data.commissionPercent ?? 0}% on new payments`} tone="brand" />
        <Stat icon="send_money" label="Paid to businesses" value={pkr(totals.paid)} hint={`${(data.payouts || []).length} payout records`} tone="info" />
        <Stat icon="hourglass_top" label="Still owed" value={pkr(totals.due)} hint="Across all businesses" tone="warning" />
      </div>

      <section className="card">
        <header className="card-header">
          <div><h2>How payouts work</h2><p>Customers pay into the Dastak Raast account. Each business earns its booking price minus the commission, fixed when the payment is verified. Send the money from your own Easypaisa, JazzCash or bank app, then record it here; the business sees it live. Records cannot be edited or deleted; reverse a wrong one instead.</p></div>
          <div className="actions"><button type="button" className="btn btn-secondary btn-sm" onClick={() => open('commission')}><Icon name="percent" />Commission: {data.commissionPercent ?? 0}%</button></div>
        </header>
      </section>

      <DataTable
        title="Balances by business"
        headers={['Business', 'Send to', 'Paid bookings', 'Earned', 'Paid out', 'Due', '']}
        rows={data.businesses || []}
        searchKeys={(row) => [row.name, row.city, row.sendTo]}
        empty="No business has been paid through Dastak yet."
        emptyIcon="account_balance_wallet"
        renderRow={(row) => (
          <tr key={row.companyId}>
            <td><b>{row.name}</b><small>{row.city}</small></td>
            <td>{row.sendTo || <span className="badge badge-warning"><Icon name="warning" />No payout account</span>}</td>
            <td className="num">{row.payments}</td>
            <td className="num">{pkr(row.earned)}{row.commission > 0 && <small>after {pkr(row.commission)} fee</small>}</td>
            <td className="num">{pkr(row.paid)}<small>{row.lastPayoutAt ? when(row.lastPayoutAt) : 'never'}</small></td>
            <td className="num"><b>{pkr(row.due)}</b></td>
            <td><button type="button" className="btn btn-sm btn-success" disabled={!(row.due > 0)} onClick={() => open('pay', row)}><Icon name="send_money" />Record payout</button></td>
          </tr>
        )}
      />

      <DataTable
        title="Payout records"
        subtitle="Permanent. Newest first."
        headers={['Entry', 'Business', 'Sent by', 'Reference', 'Amount', 'Recorded', '']}
        rows={data.payouts || []}
        searchKeys={(row) => [row.entryId, row.companyName, row.reference, row.sentTo, row.recordedByEmail]}
        empty="No payouts recorded yet."
        emptyIcon="receipt_long"
        renderRow={(row) => (
          <tr key={row.entryId}>
            <td className="mono">{row.entryId}{row.reverses && <small>reverses {row.reverses}</small>}{row.note && <small>{row.note}</small>}</td>
            <td>{row.companyName}</td>
            <td>{label(row.method)}<small>{row.sentTo}</small></td>
            <td className="mono">{row.reference || '—'}</td>
            <td className="num" style={row.amount < 0 ? { color: 'rgb(var(--danger))' } : undefined}><b>{pkr(row.amount)}</b></td>
            <td className="date">{when(row.createdAt)}<small>{row.recordedByEmail}</small></td>
            <td>{row.amount > 0 && !reversed.has(row.entryId) && <button type="button" className="btn btn-sm btn-ghost" onClick={() => open('reverse', row)}>Reverse</button>}</td>
          </tr>
        )}
      />

      <Modal
        open={Boolean(action)}
        onClose={() => setAction(null)}
        title={action?.kind === 'pay' ? `Record payout to ${action.business.name}` : action?.kind === 'reverse' ? `Reverse ${action?.entry.entryId}?` : 'Platform commission'}
        description={action?.kind === 'pay' ? `Due: ${pkr(action.business.due)}. Send the money first, then record it.` : action?.kind === 'reverse' ? `Adds a -${pkr(action?.entry.amount)} entry so the business is owed it again. Use this when a payout failed or went to the wrong account.` : 'Applies to payments verified from now on. Past payments keep the rate they were verified with.'}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setAction(null)}>Cancel</button>
          <button type="button" className={`btn ${action?.kind === 'reverse' ? 'btn-danger' : 'btn-primary'}`} disabled={busy || (action?.kind === 'pay' && !(Number(form.amount) > 0))} onClick={submit}>{busy ? 'Working…' : action?.kind === 'pay' ? 'Record payout' : action?.kind === 'reverse' ? 'Reverse payout' : 'Save commission'}</button>
        </>}
      >
        {action?.kind === 'pay' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <p className="subtle" style={{ margin: 0, fontSize: 13 }}>Send to: <b>{action.business.sendTo || 'the business has not added a payout account yet'}</b></p>
            <label className="field"><span className="label">Amount sent (PKR)</span><input className="input" type="number" step="0.01" min="0" max={action.business.due} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} /></label>
            <label className="field"><span className="label">Sent by</span><select className="input" value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>{METHODS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
            <label className="field"><span className="label">Transaction ID / reference</span><input className="input mono" value={form.reference} maxLength={120} onChange={(event) => setForm({ ...form, reference: event.target.value })} placeholder="From your Easypaisa, JazzCash or bank app" /></label>
            <label className="field"><span className="label">Note (optional)</span><input className="input" value={form.note} maxLength={500} onChange={(event) => setForm({ ...form, note: event.target.value })} /></label>
          </div>
        )}
        {action?.kind === 'reverse' && <label className="field"><span className="label">Why</span><input className="input" value={form.note} maxLength={500} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="e.g. Sent to the wrong number" /></label>}
        {action?.kind === 'commission' && <label className="field"><span className="label">Commission (%)</span><input className="input" type="number" min="0" max="50" step="0.5" value={form.commissionPercent} onChange={(event) => setForm({ ...form, commissionPercent: event.target.value })} /></label>}
      </Modal>
    </>
  );
}
