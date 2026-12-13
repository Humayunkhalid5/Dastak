// Super Admin AI console (Phase 5.5): platform pause, per-company plan and
// suspension, usage, safety queue, masked transcripts and eval runs.
// Every change asks for a reason; the server writes it to the audit history.
import { useEffect, useState } from 'react';
import { DataTable, Empty, Icon, Modal, Status } from './ui.jsx';
import { changedPhoneProblem, normalizePhoneInput, numberProblem, firstProblem } from './credentials.js';

const num = (value) => Number(value || 0).toLocaleString('en-PK');
const when = (value) => (value ? new Date(value).toLocaleString('en-PK', { dateStyle: 'medium', timeStyle: 'short' }) : '');

function ReasonModal({ action, onClose, onDone, api, toast }) {
  const [reason, setReason] = useState('');
  const [tier, setTier] = useState('free');
  const [limit, setLimit] = useState('');
  const [waId, setWaId] = useState('');
  const [waPhone, setWaPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setReason(''); setError('');
    if (action?.company) { setTier(action.company.tier); setLimit(action.company.customLimit ?? ''); setWaId(action.company.whatsappPhoneNumberId || ''); setWaPhone(action.company.whatsappDisplayPhone || ''); }
  }, [action]);
  if (!action) return null;
  const submit = async (event) => {
    event.preventDefault();
    if (reason.trim().length < 3) { setError('Give a short reason. It is saved in the audit history.'); return; }
    if (action.kind === 'plan') {
      // The same 11-digit phone rule as every other form; a number saved before it may stay as it is.
      const problem = firstProblem(
        numberProblem(limit, { label: 'Custom AI reply limit', required: false, min: 0, max: 1000000, integer: true }),
        waId.trim() && !/^\d{6,30}$/.test(waId.trim()) ? 'Use the numeric phone number ID from Meta (digits only)' : null,
        changedPhoneProblem(waPhone.trim(), action.company?.whatsappDisplayPhone || ''),
      );
      if (problem) { setError(problem); return; }
    }
    setBusy(true); setError('');
    try {
      let body;
      if (action.kind === 'plan') body = { tier, aiReplyLimit: limit === '' ? null : Number(limit), whatsappPhoneNumberId: waId.trim(), whatsappDisplayPhone: waPhone.trim(), reason };
      else body = { ...action.body, reason };
      await api(action.path, { method: 'PATCH', body: JSON.stringify(body) });
      toast(`${action.confirm} — done`);
      onDone();
    } catch (requestError) { setError(requestError.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={action.title} description={action.message}
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button type="submit" form="ai-reason" className={`btn ${action.danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>{busy ? 'Working…' : action.confirm}</button></>}>
      <form id="ai-reason" onSubmit={submit} style={{ display: 'grid', gap: 14 }}>
        {action.kind === 'plan' && (
          <>
            <label className="field"><span className="label">Plan</span>
              <select className="input" value={tier} onChange={(event) => setTier(event.target.value)}>
                {Object.values(action.plans || {}).map((plan) => <option key={plan.tier} value={plan.tier}>{plan.label} · {num(plan.aiReplies)} AI replies / month</option>)}
              </select>
            </label>
            <label className="field"><span className="label">Custom monthly AI reply limit (leave empty to use the plan)</span>
              <input className="input" type="number" min="0" max="1000000" step="1" value={limit} onChange={(event) => setLimit(event.target.value)} />
            </label>
            <label className="field"><span className="label">WhatsApp phone number ID (from Meta, leave empty to disconnect)</span>
              <input className="input" inputMode="numeric" maxLength={30} value={waId} onChange={(event) => setWaId(event.target.value.replace(/\D/g, ''))} />
            </label>
            <label className="field"><span className="label">WhatsApp number shown to staff (11 digits, numbers only)</span>
              <input className="input" type="tel" inputMode="numeric" maxLength={waPhone === (action.company?.whatsappDisplayPhone || '') && waPhone.length > 11 ? undefined : 11} value={waPhone} onChange={(event) => setWaPhone(normalizePhoneInput(event.target.value))} placeholder="03001234567" />
            </label>
          </>
        )}
        <label className="field"><span className="label">Reason</span><input className="input" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} autoFocus required /></label>
        {error && <p className="alert"><Icon name="error" />{error}</p>}
      </form>
    </Modal>
  );
}

function TranscriptModal({ bookingId, onClose, api, toast }) {
  const [data, setData] = useState(null);
  const [reason, setReason] = useState('');
  const load = async (unmask) => {
    try {
      const query = unmask ? `?unmask=1&reason=${encodeURIComponent(reason)}` : '';
      setData(await api(`/ai/transcripts/${bookingId}${query}`));
    } catch (requestError) { toast(requestError.message, 'error'); }
  };
  useEffect(() => { setData(null); setReason(''); if (bookingId) load(false); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [bookingId]);
  if (!bookingId) return null;
  return (
    <Modal open wide onClose={onClose} title={`Conversation ${data?.booking?.reference || ''}`} description={data ? `${data.booking.company} · ${data.masked ? 'Contact details hidden' : 'Unmasked view (audited)'}${data.state ? ` · mode ${data.state.mode}` : ''}` : 'Loading…'}
      footer={<button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>}>
      {data ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ maxHeight: 420, overflow: 'auto', display: 'grid', gap: 8 }}>
            {data.messages.map((message) => (
              <div key={message._id} className="card card-body" style={{ padding: 10 }}>
                <small className="subtle">{message.senderRole}{message.ai ? ` · ${message.ai.kind || 'reply'}${message.ai.model ? ` · ${message.ai.model}` : ''}${message.ai.tools?.length ? ` · tools: ${message.ai.tools.join(', ')}` : ''}` : ''} · {when(message.createdAt)}</small>
                <p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{message.text}</p>
                {(message.flags.length > 0 || message.ai?.guardrail?.passed === false || message.feedback === 'down') && (
                  <small style={{ color: 'rgb(var(--danger, 220 38 38))' }}>
                    {[...message.flags, message.ai?.guardrail?.passed === false ? `guardrail: ${(message.ai.guardrail.flags || []).join(', ')}` : null, message.feedback === 'down' ? 'thumbs down' : null].filter(Boolean).join(' · ')}
                  </small>
                )}
              </div>
            ))}
            {!data.messages.length && <Empty icon="chat" title="No messages" />}
          </div>
          {data.masked && (
            <form onSubmit={(event) => { event.preventDefault(); load(true); }} style={{ display: 'flex', gap: 8 }}>
              <input className="input" placeholder="Reason to view unmasked text (audited)" value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} required style={{ flex: 1 }} />
              <button type="submit" className="btn btn-secondary btn-sm"><Icon name="visibility" />Unmask</button>
            </form>
          )}
        </div>
      ) : <p className="subtle">Loading…</p>}
    </Modal>
  );
}

export default function AiConsole({ data, api, toast, reload }) {
  const [safety, setSafety] = useState(null);
  const [evals, setEvals] = useState(null);
  const [action, setAction] = useState(null);
  const [transcript, setTranscript] = useState(null);
  const loadExtras = async () => {
    try {
      const [safetyResult, evalResult] = await Promise.all([api('/ai/safety'), api('/ai/evals')]);
      setSafety(safetyResult); setEvals(evalResult);
    } catch (requestError) { toast(requestError.message, 'error'); }
  };
  useEffect(() => { loadExtras(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const platform = data.platform || {};
  const totals = data.totals || {};
  const queue = data.queue || {};
  const paused = Boolean(platform.paused);
  const done = () => { setAction(null); reload(); loadExtras(); };

  return (
    <>
      <section className="card">
        <header className="card-header">
          <div>
            <h2>AI status</h2>
            <p>
              {!platform.enabled || !platform.providerReady ? 'AI is off in server settings (AI_ENABLED=false or no GROQ_API_KEY). Chats go to staff and the no-AI fallback is used.' : paused ? `Paused by an admin: ${platform.reason || 'no reason given'}` : `Running on ${platform.provider}${platform.fallbackProvider ? `, fallback ${platform.fallbackProvider}` : ''}`}
            </p>
          </div>
          <button type="button" className={`btn btn-sm ${paused ? 'btn-success' : 'btn-danger'}`}
            onClick={() => setAction({ path: '/ai/platform', body: { paused: !paused }, title: paused ? 'Resume AI for every business?' : 'Pause AI for every business?', message: paused ? 'AI replies and staff tools start working again within 15 seconds.' : 'Customer chats go to the business staff and AI writing tools stop, within 15 seconds. Nothing is deleted.', confirm: paused ? 'Resume AI' : 'Pause AI', danger: !paused })}>
            <Icon name={paused ? 'play_arrow' : 'pause'} />{paused ? 'Resume AI' : 'Pause all AI'}
          </button>
        </header>
      </section>

      <div className="metrics">
        <div className="card metric"><span className="metric-top">AI replies ({data.month})<span className="metric-icon tone-brand"><Icon name="smart_toy" fill /></span></span><span><b>{num(totals.aiReplies)}</b><small style={{ display: 'block', marginTop: 4 }}>{totals.assistantsOn || 0} assistants on</small></span></div>
        <div className="card metric"><span className="metric-top">Model calls<span className="metric-icon tone-info"><Icon name="bolt" fill /></span></span><span><b>{num(totals.calls)}</b><small style={{ display: 'block', marginTop: 4 }}>{num(totals.tokens)} tokens</small></span></div>
        <div className="card metric"><span className="metric-top">Handoffs<span className="metric-icon tone-warning"><Icon name="support_agent" fill /></span></span><span><b>{num(totals.handoffs)}</b><small style={{ display: 'block', marginTop: 4 }}>to business staff</small></span></div>
        <div className="card metric"><span className="metric-top">Paid-price equivalent<span className="metric-icon tone-success"><Icon name="savings" fill /></span></span><span><b>${Number(totals.equivalentCostUsd || 0).toFixed(2)}</b><small style={{ display: 'block', marginTop: 4 }}>you pay $0 on the free tier</small></span></div>
        <div className="card metric"><span className="metric-top">Job queue<span className="metric-icon tone-violet"><Icon name="queue" fill /></span></span><span><b>{queue.mode === 'redis' ? 'Redis' : 'In memory'}</b><small style={{ display: 'block', marginTop: 4 }}>{Object.entries(queue.stats || {}).map(([key, value]) => `${key}: ${typeof value === 'object' ? Object.values(value).reduce((a, b) => a + (Number(b) || 0), 0) : value}`).join(' · ') || 'no stats'}</small></span></div>
      </div>

      <DataTable
        title="Businesses"
        subtitle="Plan, monthly AI use and suspension"
        headers={['Business', 'Plan', 'AI replies', 'Handoffs', 'Thumbs down', 'Calls', '']}
        rows={data.companies || []}
        searchKeys={(row) => [row.name, row.city, row.tier]}
        renderRow={(row) => (
          <tr key={row._id}>
            <td><b>{row.name}</b><small>{row.city} · {row.assistantOn ? 'assistant on' : 'assistant off'}{row.whatsappOn ? ` · WhatsApp ${row.whatsappDisplayPhone}` : ''}{row.aiSuspended ? ` · AI suspended: ${row.aiSuspendedReason}` : ''}</small></td>
            <td>{row.planLabel}<small>{row.customLimit != null ? 'custom limit' : 'plan limit'}</small></td>
            <td className="num">{num(row.aiReplies)} / {num(row.aiReplyLimit)}</td>
            <td className="num">{num(row.handoffs)}</td>
            <td className="num">{num(row.thumbsDown)}</td>
            <td className="num">{num(row.calls)}{row.rateLimited ? <small>{row.rateLimited} rate-limited</small> : null}</td>
            <td style={{ whiteSpace: 'nowrap' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAction({ kind: 'plan', company: row, plans: data.plans, path: `/ai/companies/${row._id}`, title: `Plan and channels for ${row.name}`, message: 'Limits apply from the next AI reply.', confirm: 'Save' })}>Plan & WhatsApp</button>{' '}
              <button type="button" className={`btn btn-sm ${row.aiSuspended ? 'btn-success' : 'btn-ghost'}`} onClick={() => setAction({ path: `/ai/companies/${row._id}`, body: { aiSuspended: !row.aiSuspended }, title: row.aiSuspended ? `Restore AI for ${row.name}?` : `Suspend AI for ${row.name}?`, message: row.aiSuspended ? 'Their assistant and AI tools work again.' : 'Their customer chats go to staff and AI writing tools stop. The business sees the reason.', confirm: row.aiSuspended ? 'Restore AI' : 'Suspend AI', danger: !row.aiSuspended })}>{row.aiSuspended ? 'Restore' : 'Suspend'}</button>
            </td>
          </tr>
        )}
        empty="No approved businesses yet"
      />

      <div className="grid-2">
        <DataTable
          title="Safety queue"
          subtitle={safety ? `Flagged chats in the last ${safety.days} days` : 'Loading…'}
          headers={['Chat', 'Why', 'Last']}
          rows={safety?.items || []}
          loading={!safety}
          renderRow={(row) => (
            <tr key={row.bookingId} style={{ cursor: 'pointer' }} onClick={() => setTranscript(row.bookingId)}>
              <td><b className="mono">{row.reference}</b><small>{row.company}</small></td>
              <td>{row.kinds.map((kind) => <Status key={kind} value={kind.replace(/_/g, ' ')} />)}</td>
              <td>{when(row.lastAt)}</td>
            </tr>
          )}
          empty="Nothing flagged"
          emptyIcon="verified_user"
        />
        <DataTable
          title="Eval runs"
          subtitle="Latest results of npm run eval:chat"
          headers={['Run', 'Result', 'Failures']}
          rows={evals?.runs || []}
          loading={!evals}
          renderRow={(run) => (
            <tr key={run.file}>
              <td>{when(run.at)}<small>{run.live ? 'live model' : 'offline (fake model)'}</small></td>
              <td className="num">{run.passed} / {run.total}</td>
              <td>{run.failed.length ? run.failed.map((item) => item.id).join(', ') : 'none'}</td>
            </tr>
          )}
          empty="No eval runs yet"
          emptyIcon="science"
        />
      </div>

      <ReasonModal action={action} onClose={() => setAction(null)} onDone={done} api={api} toast={toast} />
      <TranscriptModal bookingId={transcript} onClose={() => setTranscript(null)} api={api} toast={toast} />
    </>
  );
}
