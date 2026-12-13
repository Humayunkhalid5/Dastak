import { useState } from 'react';
import api from '../../../services/api';
import { useLiveQuery } from '../../../hooks/useLiveQuery';
import { usePageChrome } from '../../../hooks/usePageChrome';
import { useFeedback } from '../../../hooks/useFeedback';
import { Alert, EmptyState, SkeletonRows, Spinner } from '../../../components/ui';
import { normalizePhoneInput } from '../../../utils/credentials';

const pkr = (value) => `PKR ${Number(value || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (value) => (value ? new Date(value).toLocaleString('en-PK', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const METHOD = { easypaisa: 'Easypaisa', jazzcash: 'JazzCash', bank: 'Bank transfer', raast: 'Raast', cash: 'Cash', other: 'Other' };

function Stat({ icon, label, value, hint, tone = 'brand' }) {
  return (
    <div className="card card-pad">
      <div className="flex items-center justify-between text-[13px] text-muted">{label}<span className={`grid h-9 w-9 place-items-center rounded-xl bg-${tone}-soft text-${tone}-fg`}><span className="material-symbols-outlined text-[19px]">{icon}</span></span></div>
      <p className="mt-3 text-[22px] font-bold tabular-nums tracking-tight">{value}</p>
      {hint && <p className="mt-1 text-[12px] text-subtle">{hint}</p>}
    </div>
  );
}

function AccountForm({ account, onSaved }) {
  const { toast } = useFeedback();
  // Starts from the saved account; the parent remounts this form when it changes.
  const [form, setForm] = useState(() => ({ method: account?.method || 'easypaisa', accountTitle: account?.accountTitle || '', accountNumber: account?.accountNumber || '', bankName: account?.bankName || '' }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (event) => {
    event.preventDefault();
    setError('');
    // The same checks the server makes, so mistakes show before saving.
    const number = form.accountNumber.replace(/\s+/g, '').toUpperCase();
    const problem = form.accountTitle.trim().length < 3 ? 'Enter the account title exactly as the bank or wallet shows it'
      : form.method === 'bank' ? (!/^PK\d{2}[A-Z]{4}[A-Z0-9]{16}$/.test(number) ? 'Enter a valid Pakistani IBAN (24 characters, starts with PK)' : form.bankName.trim().length < 2 ? 'Enter the bank name' : null)
        : (!/^03\d{9}$/.test(number) ? 'Enter the 11-digit mobile number of the wallet, e.g. 03001234567' : null);
    if (problem) { setError(problem); return; }
    setBusy(true);
    try { await api.put('/company/payout-account', form); toast.success('Payout account saved.'); onSaved(); }
    catch (requestError) { setError(requestError.message); }
    finally { setBusy(false); }
  };
  const bank = form.method === 'bank';
  return (
    <form onSubmit={save} className="card card-pad grid gap-4">
      <div>
        <h2 className="card-title">Where should Dastak pay you?</h2>
        <p className="mt-1 text-[13px] text-muted">Customers pay Dastak; Dastak sends your share here. Only the business owner can change it.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {[['easypaisa', 'Easypaisa'], ['jazzcash', 'JazzCash'], ['bank', 'Bank account']].map(([value, label]) => (
          <button key={value} type="button" onClick={() => setForm({ ...form, method: value, ...((value === 'bank') !== bank ? { accountNumber: '' } : {}) })} aria-pressed={form.method === value} className={`rounded-xl border px-4 py-2.5 text-[13.5px] font-semibold ${form.method === value ? 'border-brand bg-brand-soft/50 ring-1 ring-brand' : 'border-line hover:border-line-strong'}`}>{label}</button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-[13px] font-medium">Account title<input className="input" value={form.accountTitle} maxLength={80} onChange={(event) => setForm({ ...form, accountTitle: event.target.value })} placeholder="Exactly as the bank or wallet shows it" /></label>
        <label className="grid gap-1.5 text-[13px] font-medium">{bank ? 'IBAN' : 'Wallet mobile number'}<input className="input font-mono" value={form.accountNumber} maxLength={bank ? 34 : 11} inputMode={bank ? 'text' : 'numeric'} onChange={(event) => setForm({ ...form, accountNumber: bank ? event.target.value.toUpperCase() : normalizePhoneInput(event.target.value) })} placeholder={bank ? 'PK00ABCD0000000000000000' : '03001234567'} /></label>
        {bank && <label className="grid gap-1.5 text-[13px] font-medium">Bank name<input className="input" value={form.bankName} maxLength={60} onChange={(event) => setForm({ ...form, bankName: event.target.value })} placeholder="e.g. Meezan Bank" /></label>}
      </div>
      <Alert>{error}</Alert>
      <div className="flex justify-end"><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <><Spinner /> Saving</> : 'Save payout account'}</button></div>
    </form>
  );
}

export default function CompanyPayouts() {
  usePageChrome({ title: 'Payouts', subtitle: 'What customers paid through Dastak, and what Dastak has sent you.' });
  const { data, error, loading, refresh } = useLiveQuery('/company/payouts', { events: ['payout:event', 'payment:event'] });

  if (loading && !data) return <div className="card card-pad"><SkeletonRows rows={5} /></div>;
  if (error && !data) return <div className="card"><EmptyState icon="lock" title="Payouts are for the owner and managers">{error.message}</EmptyState></div>;

  const balance = data?.balance || {};
  const payouts = data?.payouts || [];
  const earnings = data?.earnings || [];
  return (
    <div className="grid gap-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat icon="account_balance_wallet" label="Earned" value={pkr(balance.earned)} hint={`${balance.payments || 0} paid bookings${data?.commissionPercent ? ` · after ${data.commissionPercent}% Dastak fee` : ''}`} tone="success" />
        <Stat icon="send_money" label="Paid to you" value={pkr(balance.paid)} hint={`${payouts.filter((row) => row.amount > 0).length} payouts`} tone="info" />
        <Stat icon="hourglass_top" label="Still due to you" value={pkr(balance.due)} hint={balance.due > 0 ? 'Dastak sends this to your payout account' : 'All settled'} tone={balance.due > 0 ? 'warning' : 'success'} />
      </div>

      {!data?.payoutAccount?.method && <Alert tone="warning">Add your payout account below so Dastak can send you your money.</Alert>}
      <AccountForm key={data?.payoutAccount?.updatedAt || 'new'} account={data?.payoutAccount} onSaved={refresh} />

      <section className="card overflow-hidden">
        <div className="card-header"><h2 className="card-title">Payouts from Dastak</h2></div>
        {payouts.length ? (
          <div className="overflow-x-auto"><table className="table min-w-[620px]">
            <thead><tr><th>Date</th><th>Payout</th><th>Sent by</th><th>Reference</th><th className="text-right">Amount</th></tr></thead>
            <tbody>{payouts.map((row) => (
              <tr key={row.entryId}>
                <td className="whitespace-nowrap text-muted">{when(row.createdAt)}</td>
                <td><span className="font-mono text-[12px]">{row.entryId}</span>{row.reverses && <span className="badge badge-danger ml-2">Reversal</span>}{row.note && <p className="text-[12px] text-subtle">{row.note}</p>}</td>
                <td>{METHOD[row.method] || row.method}<p className="text-[12px] text-subtle">{row.sentTo}</p></td>
                <td className="font-mono text-[12px]">{row.reference || '—'}</td>
                <td className={`text-right font-semibold tabular-nums ${row.amount < 0 ? 'text-danger-fg' : ''}`}>{pkr(row.amount)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <EmptyState icon="send_money" title="No payouts yet">They appear here the moment Dastak records one.</EmptyState>}
      </section>

      <section className="card overflow-hidden">
        <div className="card-header"><h2 className="card-title">Paid bookings</h2></div>
        {earnings.length ? (
          <div className="overflow-x-auto"><table className="table min-w-[680px]">
            <thead><tr><th>Date</th><th>Booking</th><th>Customer</th><th className="text-right">Price</th><th className="text-right">Dastak fee</th><th className="text-right">Your share</th></tr></thead>
            <tbody>{earnings.map((row) => (
              <tr key={row.entryId}>
                <td className="whitespace-nowrap text-muted">{when(row.createdAt)}</td>
                <td><span className="font-mono text-[12px]">{row.bookingReference}</span><p className="text-[12px] text-subtle">{row.serviceName}</p></td>
                <td>{row.customerName}</td>
                <td className="text-right tabular-nums">{pkr(row.baseAmount)}</td>
                <td className="text-right tabular-nums text-muted">{row.commissionAmount ? `${pkr(row.commissionAmount)} (${row.commissionPercent}%)` : '—'}</td>
                <td className="text-right font-semibold tabular-nums">{pkr(row.businessShare)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <EmptyState icon="receipt_long" title="No paid bookings yet">Each booking a customer pays for through Dastak shows up here.</EmptyState>}
      </section>
    </div>
  );
}
