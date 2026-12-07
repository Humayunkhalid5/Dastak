// Trust & quality (Phase 6.7): flags from rules over reviews, businesses,
// customers and chats. Nothing is removed automatically; the admin decides.
import { useState } from 'react';
import { DataTable, Icon, Modal } from './ui.jsx';

const KIND_LABELS = {
  review_burst: 'Review burst',
  duplicate_review_text: 'Copied review text',
  new_account_review: 'Review from a brand-new account',
  review_without_finished_job: 'Review on an unfinished job',
  self_review: 'Owner reviewed own business',
  review_spree: 'Many reviews in one day',
  shared_phone: 'Shared phone number',
  shared_registration: 'Shared registration number',
  high_cancellations: 'Many cancelled jobs',
  customer_cancels: 'Customer often cancels',
  chat_spam: 'Copy-pasted chat messages',
  off_platform_payment: 'Asks for payment outside Dastak',
};
const TONE = { high: 'badge-danger', medium: 'badge-warning', low: 'badge-neutral' };

export default function Trust({ data, api, toast, reload }) {
  const [action, setAction] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const counts = data.counts || {};

  const decide = async (decision, hideReview = false) => {
    setBusy(true);
    try {
      await api('/trust/decide', { method: 'POST', body: JSON.stringify({ key: action.key, decision, note, hideReview }) });
      toast(decision === 'dismissed' ? 'Flag dismissed' : hideReview ? 'Review hidden and flag closed' : 'Marked as handled');
      setAction(null); setNote('');
      reload();
    } catch (error) { toast(error.message, 'error'); } finally { setBusy(false); }
  };

  return (
    <>
      <section className="card">
        <header className="card-header">
          <div>
            <h2>Trust & quality</h2>
            <p>Signals from the last {data.days || 30} days: fake-looking reviews, duplicate businesses, frequent cancellations, chat spam and requests to pay outside Dastak. Check each one before acting; nothing is removed automatically.</p>
          </div>
        </header>
        <div className="card-body" style={{ display: 'flex', gap: 24 }}>
          {['high', 'medium', 'low'].map((level) => <div key={level}><small>{level[0].toUpperCase() + level.slice(1)}</small><b style={{ display: 'block', fontSize: 20 }}>{counts[level] || 0}</b></div>)}
          <div><small>Decided so far</small><b style={{ display: 'block', fontSize: 20 }}>{data.decidedTotal || 0}</b></div>
        </div>
      </section>

      <DataTable
        title="Open flags"
        subtitle={data.total > (data.flags || []).length ? `Highest severity first · showing ${(data.flags || []).length} of ${data.total}` : 'Highest severity first'}
        headers={['Signal', 'About', 'Why', '']}
        rows={data.flags || []}
        searchKeys={(row) => [row.kind, KIND_LABELS[row.kind], row.target?.name, row.reason]}
        empty="Nothing needs a look right now."
        emptyIcon="verified_user"
        renderRow={(row) => (
          <tr key={row.key}>
            <td><span className={`badge ${TONE[row.severity] || 'badge-neutral'}`}>{row.severity}</span> <b>{KIND_LABELS[row.kind] || row.kind}</b></td>
            <td>{row.target?.name}<small>{row.target?.type}</small></td>
            <td>{row.reason}{row.evidence?.text || row.evidence?.example ? <small>“{row.evidence.text || row.evidence.example}”</small> : null}</td>
            <td><button type="button" className="btn btn-sm btn-ghost" onClick={() => { setAction(row); setNote(''); }}><Icon name="gavel" />Decide</button></td>
          </tr>
        )}
      />

      <Modal
        open={Boolean(action)}
        onClose={() => setAction(null)}
        title={action ? KIND_LABELS[action.kind] || action.kind : ''}
        description={action ? `${action.target?.name}: ${action.reason}` : ''}
        footer={<>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => decide('dismissed')}>Not a problem</button>
          {action?.target?.type === 'Review' && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => decide('actioned', true)}>Hide review</button>}
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => decide('actioned')}>Handled</button>
        </>}
      >
        <p style={{ marginTop: 0 }}>To suspend a business, use Access & listing. "Handled" only closes the flag.</p>
        <label className="field"><span>Note (optional)</span>
          <input className="input" value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} placeholder="e.g. Same owner runs two branches" />
        </label>
      </Modal>
    </>
  );
}
