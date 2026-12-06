// Plan billing (Phase 5.4): monthly invoices for businesses on paid plans.
// Payments arrive by bank transfer, JazzCash or Easypaisa and are recorded here
// by hand; no card or wallet details are ever entered.
import { useState } from 'react';
import { DataTable, Icon, Modal, Status } from './ui.jsx';

const money = (value) => `PKR ${Number(value || 0).toLocaleString('en-PK')}`;
const day = (value) => (value ? new Date(value).toLocaleDateString('en-PK', { dateStyle: 'medium' }) : '');
const METHODS = [['bank', 'Bank transfer'], ['jazzcash', 'JazzCash'], ['easypaisa', 'Easypaisa'], ['cash', 'Cash'], ['other', 'Other']];

export default function Billing({ data, api, download, toast, reload }) {
  const [period, setPeriod] = useState(data.currentPeriod || new Date().toISOString().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState(null); // { kind: 'pay' | 'void', invoice }
  const [method, setMethod] = useState('bank');
  const [text, setText] = useState('');
  const totals = data.totals || {};

  const generate = async () => {
    setBusy(true);
    try {
      const { summary } = await api('/billing/generate', { method: 'POST', body: JSON.stringify({ period }) });
      toast(`${summary.created} new invoice${summary.created === 1 ? '' : 's'} for ${summary.period}${summary.existing ? ` (${summary.existing} already existed)` : ''}`);
      reload();
    } catch (error) { toast(error.message, 'error'); } finally { setBusy(false); }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const { kind, invoice } = action;
      if (kind === 'pay') await api(`/billing/invoices/${invoice.id}/payment`, { method: 'POST', body: JSON.stringify({ method, reference: text }) });
      else await api(`/billing/invoices/${invoice.id}/void`, { method: 'POST', body: JSON.stringify({ reason: text }) });
      toast(kind === 'pay' ? `Payment recorded for ${invoice.number}` : `${invoice.number} voided`);
      setAction(null); setText('');
      reload();
    } catch (error) { toast(error.message, 'error'); } finally { setBusy(false); }
  };

  return (
    <>
      <section className="card">
        <header className="card-header">
          <div>
            <h2>Monthly plan invoices</h2>
            <p>Businesses on Pro or Business get one invoice a month with their AI usage. Free plans are not invoiced. Plan prices come from server/src/config/plans.js.</p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input className="input" type="month" value={period} onChange={(event) => setPeriod(event.target.value)} aria-label="Billing month" />
            <button type="button" className="btn btn-sm btn-primary" disabled={busy || !period} onClick={generate}><Icon name="receipt_long" />Create invoices</button>
          </div>
        </header>
        <div className="card-body" style={{ display: 'flex', gap: 24 }}>
          <div><small>Collected</small><b style={{ display: 'block', fontSize: 20 }}>{money(totals.paidPKR)}</b></div>
          <div><small>Still due</small><b style={{ display: 'block', fontSize: 20 }}>{money(totals.duePKR)}</b></div>
        </div>
      </section>

      <DataTable
        title="Invoices"
        subtitle="Newest first"
        headers={['Invoice', 'Business', 'Plan', 'AI replies', 'Total', 'Status', '']}
        rows={data.invoices || []}
        searchKeys={(row) => [row.number, row.companyName, row.period, row.status]}
        empty="No invoices yet. Pick a month and create them."
        emptyIcon="receipt_long"
        renderRow={(row) => (
          <tr key={row.id}>
            <td><b>{row.number}</b><small>{row.period} · due {day(row.dueAt)}</small></td>
            <td>{row.companyName}</td>
            <td>{row.planLabel}</td>
            <td className="num">{Number(row.usage?.aiReplies || 0).toLocaleString('en-PK')} / {Number(row.usage?.aiReplyLimit || 0).toLocaleString('en-PK')}</td>
            <td className="num">{money(row.totalPKR)}</td>
            <td><Status value={row.status === 'due' ? 'Pending' : row.status === 'paid' ? 'Paid' : 'Cancelled'} />{row.status === 'paid' && <small>{row.payment.method} {row.payment.reference} · {day(row.paidAt)}</small>}{row.status === 'void' && <small>{row.voidReason}</small>}</td>
            <td style={{ whiteSpace: 'nowrap' }}>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => download(`/billing/invoices/${row.id}/pdf`, `${row.number}.pdf`).catch((error) => toast(error.message, 'error'))}><Icon name="download" />PDF</button>
              {row.status === 'due' && <button type="button" className="btn btn-sm btn-success" onClick={() => { setAction({ kind: 'pay', invoice: row }); setText(''); }}>Record payment</button>}
              {row.status === 'due' && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setAction({ kind: 'void', invoice: row }); setText(''); }}>Void</button>}
            </td>
          </tr>
        )}
      />

      <Modal
        open={Boolean(action)}
        onClose={() => setAction(null)}
        title={action?.kind === 'pay' ? `Record payment for ${action?.invoice.number}` : `Void ${action?.invoice.number}?`}
        description={action?.kind === 'pay' ? `${action?.invoice.companyName} · ${money(action?.invoice.totalPKR)}. Record it only after the money has arrived.` : 'A voided invoice stays in the history but is no longer due.'}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setAction(null)}>Cancel</button>
          <button type="button" className={`btn ${action?.kind === 'pay' ? 'btn-success' : 'btn-danger'}`} disabled={busy || (action?.kind === 'void' && text.trim().length < 3)} onClick={submit}>{action?.kind === 'pay' ? 'Record payment' : 'Void invoice'}</button>
        </>}
      >
        {action?.kind === 'pay' && (
          <label className="field"><span>Paid by</span>
            <select className="input" value={method} onChange={(event) => setMethod(event.target.value)}>{METHODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          </label>
        )}
        <label className="field"><span>{action?.kind === 'pay' ? 'Transaction reference (optional)' : 'Reason'}</span>
          <input className="input" value={text} maxLength={action?.kind === 'pay' ? 120 : 300} onChange={(event) => setText(event.target.value)} placeholder={action?.kind === 'pay' ? 'e.g. TXN 4829301' : 'e.g. Plan changed mid-month'} />
        </label>
      </Modal>
    </>
  );
}
