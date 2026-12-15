import { useState } from 'react';
import api, { buildUrl, getActiveSessionToken } from '../../../services/api';
import { usePageChrome } from '../../../hooks/usePageChrome';
import { useFeedback } from '../../../hooks/useFeedback';
import { useLiveQuery, revalidate, setQueryData } from '../../../hooks/useLiveQuery';
import { Alert, EmptyState, Field, SkeletonRows, Spinner, Tabs } from '../../../components/ui';

// The business owner's control room for the AI assistant (Phases 1–4):
// when it answers, how it sounds, what it knows, what it could not answer,
// a test console, usage and the daily digest.

const SETTINGS = '/ai/settings';
const KNOWLEDGE = '/ai/knowledge';
const GAPS = '/ai/gaps';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MODES = [
  ['when_unavailable', 'When nobody is available', 'Answers only while no one from the team is online or you are set to Busy/Away. Recommended.'],
  ['after_hours', 'Outside business hours', 'Answers only when you are closed.'],
  ['ai_first', 'Always first', 'Answers every new message; your team can take over any time.'],
];

function Toggle({ checked, onChange, label, hint, disabled }) {
  return (
    <label className={`flex items-start gap-3 ${disabled ? 'opacity-60' : ''}`}>
      <input type="checkbox" className="checkbox mt-1" checked={Boolean(checked)} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span><span className="block text-[13.5px] font-medium text-ink">{label}</span>{hint && <span className="block text-[12.5px] text-muted">{hint}</span>}</span>
    </label>
  );
}

function defaultHours() {
  return [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '10:00', close: '20:00', closed: day === 0 }));
}

// ------------------------------------------------------------------ settings
function SettingsTab({ data }) {
  const { toast } = useFeedback();
  const [draft, setDraft] = useState(() => ({ ...data.settings, businessHours: data.settings.businessHours?.length ? data.settings.businessHours : defaultHours() }));
  const [consent, setConsent] = useState(Boolean(data.settings.consentAt));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const setPermission = (key, value) => setDraft((current) => ({ ...current, permissions: { ...current.permissions, [key]: value } }));
  const setDigest = (key, value) => setDraft((current) => ({ ...current, digest: { ...current.digest, [key]: value } }));
  const setAutoDispatch = (key, value) => setDraft((current) => ({ ...current, autoDispatch: { ...current.autoDispatch, [key]: value } }));
  const setHour = (day, key, value) => set('businessHours', draft.businessHours.map((row) => (row.day === day ? { ...row, [key]: value } : row)));

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const body = {
        enabled: Boolean(draft.enabled), mode: draft.mode, graceSeconds: Number(draft.graceSeconds), takeoverMinutes: Number(draft.takeoverMinutes), maxAiTurnsPerDay: Number(draft.maxAiTurnsPerDay),
        timezone: draft.timezone || 'Asia/Karachi', tone: draft.tone, greeting: draft.greeting || '', signature: draft.signature || '', awayMessage: draft.awayMessage || '',
        businessHours: draft.businessHours.map(({ day, open, close, closed }) => ({ day, open, close, closed: Boolean(closed) })),
        holidays: (draft.holidays || []).filter((holiday) => holiday.date),
        permissions: draft.permissions || {}, answerWhilePending: Boolean(draft.answerWhilePending),
        handoffTopics: String(Array.isArray(draft.handoffTopics) ? draft.handoffTopics.join(',') : draft.handoffTopics || '').split(',').map((topic) => topic.trim()).filter(Boolean),
        digest: { enabled: Boolean(draft.digest?.enabled), email: Boolean(draft.digest?.email), hour: Number(draft.digest?.hour ?? 8) },
        autoDispatch: { enabled: draft.autoDispatch?.enabled !== false, waitMinutes: Math.min(240, Math.max(2, Number(draft.autoDispatch?.waitMinutes ?? 10) || 10)) },
        ...(consent && !data.settings.consentAt ? { consent: true } : {}),
      };
      const result = await api.put(SETTINGS, body);
      setQueryData(SETTINGS, (current) => ({ ...current, settings: result.settings || { ...current.settings, ...body } }));
      revalidate(SETTINGS);
      toast.success('AI assistant settings saved');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="grid gap-6">
      <section className="card">
        <div className="card-header"><div><h2 className="card-title">Answering customers</h2><p className="text-[12.5px] text-subtle">The assistant replies in your business's name, only from your catalogue, stock, hours and knowledge base.</p></div></div>
        <div className="grid gap-5 p-5 sm:p-6">
          {!data.settings.consentAt && (
            <Toggle checked={consent} onChange={setConsent} label="I agree that customer messages are processed by an AI model to answer on my behalf"
              hint="Messages are sent to the AI provider (Groq) without card or CNIC numbers. You can turn the assistant off at any time." />
          )}
          <Toggle checked={draft.enabled} onChange={(value) => set('enabled', value)} disabled={!consent && !data.settings.consentAt} label="Turn on the AI assistant" hint="Off: customers get your away message instead." />
          <div className="grid gap-2">
            <span className="label">When should it answer?</span>
            {MODES.map(([key, title, hint]) => (
              <label key={key} className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 ${draft.mode === key ? 'border-brand bg-brand-soft/40' : 'border-line'}`}>
                <input type="radio" name="mode" className="mt-1" checked={draft.mode === key} onChange={() => set('mode', key)} />
                <span><span className="block text-[13.5px] font-medium">{title}</span><span className="block text-[12.5px] text-muted">{hint}</span></span>
              </label>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Wait before answering (seconds)" hint="Gives your team a chance first"><input className="input" type="number" min={10} max={600} value={draft.graceSeconds} onChange={(event) => set('graceSeconds', event.target.value)} /></Field>
            <Field label="Takeover lasts (minutes)" hint="After a person replies, AI stays quiet"><input className="input" type="number" min={5} max={1440} value={draft.takeoverMinutes} onChange={(event) => set('takeoverMinutes', event.target.value)} /></Field>
            <Field label="AI replies per chat per day" hint="Then it hands over to you"><input className="input" type="number" min={1} max={100} value={draft.maxAiTurnsPerDay} onChange={(event) => set('maxAiTurnsPerDay', event.target.value)} /></Field>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header"><div><h2 className="card-title">Business hours</h2><p className="text-[12.5px] text-subtle">Used to tell customers when the team is back. Overnight shifts (e.g. 18:00–02:00) work.</p></div></div>
        <div className="grid gap-2 p-5 sm:p-6">
          {draft.businessHours.slice().sort((a, b) => ((a.day + 6) % 7) - ((b.day + 6) % 7)).map((row) => (
            <div key={row.day} className="grid grid-cols-[52px_1fr_1fr_auto] items-center gap-2 text-[13px]">
              <span className="font-medium">{DAYS[row.day]}</span>
              <input className="input input-sm" type="time" value={row.open || ''} disabled={row.closed} onChange={(event) => setHour(row.day, 'open', event.target.value)} aria-label={`${DAYS[row.day]} opens`} />
              <input className="input input-sm" type="time" value={row.close || ''} disabled={row.closed} onChange={(event) => setHour(row.day, 'close', event.target.value)} aria-label={`${DAYS[row.day]} closes`} />
              <label className="flex items-center gap-1.5 text-[12.5px] text-muted"><input type="checkbox" className="checkbox" checked={Boolean(row.closed)} onChange={(event) => setHour(row.day, 'closed', event.target.checked)} /> Closed</label>
            </div>
          ))}
          <Field label="Holidays" hint="One date per line, YYYY-MM-DD (e.g. Eid)" className="mt-3">
            <textarea className="textarea" rows={2} value={(draft.holidays || []).map((holiday) => holiday.date).join('\n')} onChange={(event) => set('holidays', event.target.value.split(/\s+/).filter(Boolean).map((date) => ({ date })))} />
          </Field>
        </div>
      </section>

      <section className="card">
        <div className="card-header"><h2 className="card-title">Voice and permissions</h2></div>
        <div className="grid gap-5 p-5 sm:p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Tone"><select className="select" value={draft.tone} onChange={(event) => set('tone', event.target.value)}><option value="friendly">Warm and friendly</option><option value="formal">Polite and formal</option></select></Field>
            <Field label="Sign-off (optional)"><input className="input" maxLength={120} value={draft.signature || ''} onChange={(event) => set('signature', event.target.value)} placeholder="Team Alpha Cooling" /></Field>
          </div>
          <Field label="Away message (optional)" hint="Sent when the assistant is off or can't answer. {opening} becomes e.g. “tomorrow at 10:00”."><textarea className="textarea" rows={2} maxLength={500} value={draft.awayMessage || ''} onChange={(event) => set('awayMessage', event.target.value)} /></Field>
          <Field label="Always hand these topics to a person" hint="Comma separated"><input className="input" value={Array.isArray(draft.handoffTopics) ? draft.handoffTopics.join(', ') : draft.handoffTopics || ''} onChange={(event) => set('handoffTopics', event.target.value)} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Toggle checked={draft.permissions?.sharePrices !== false} onChange={(value) => setPermission('sharePrices', value)} label="Share prices" />
            <Toggle checked={draft.permissions?.shareStock !== false} onChange={(value) => setPermission('shareStock', value)} label="Share stock availability" />
            <Toggle checked={draft.permissions?.stockAsBands !== false} onChange={(value) => setPermission('stockAsBands', value)} label="Only say available / low / out" hint="Never exact quantities" />
            <Toggle checked={draft.permissions?.shareBookingStatus !== false} onChange={(value) => setPermission('shareBookingStatus', value)} label="Tell customers their booking status" />
            <Toggle checked={draft.permissions?.createBookingDrafts} onChange={(value) => setPermission('createBookingDrafts', value)} label="Prepare bookings in chat" hint="Customer confirms with a “Book this” button" />
            <Toggle checked={draft.answerWhilePending !== false} onChange={(value) => set('answerWhilePending', value)} label="Keep answering simple questions while waiting for a person" />
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header"><div><h2 className="card-title">Daily digest</h2><p className="text-[12.5px] text-subtle">A morning summary: revenue, waiting chats, hand-offs, low stock and bad reviews.</p></div></div>
        <div className="grid gap-4 p-5 sm:grid-cols-3 sm:p-6">
          <Toggle checked={draft.digest?.enabled} onChange={(value) => setDigest('enabled', value)} label="Send me a daily digest" />
          <Toggle checked={draft.digest?.email} onChange={(value) => setDigest('email', value)} disabled={!draft.digest?.enabled} label="Also by email" hint="Needs email set up on the server" />
          <Field label="Send at (hour)"><input className="input" type="number" min={0} max={23} value={draft.digest?.hour ?? 8} onChange={(event) => setDigest('hour', event.target.value)} /></Field>
        </div>
      </section>

      <section className="card">
        <div className="card-header"><div><h2 className="card-title">AI auto-dispatch</h2><p className="text-[12.5px] text-subtle">When nobody from your team is available (you set Away, nobody has the workspace open, or you are closed), the AI gives a waiting job to the technician whose skills fit it best, and tells the customer. If nobody fits, it only notifies you.</p></div></div>
        <div className="grid gap-4 p-5 sm:grid-cols-2 sm:p-6">
          <Toggle checked={draft.autoDispatch?.enabled !== false} onChange={(value) => setAutoDispatch('enabled', value)} label="Let the AI assign jobs when the team is away" />
          <Field label="Wait this many minutes first"><input className="input" type="number" min={2} max={240} value={draft.autoDispatch?.waitMinutes ?? 10} disabled={draft.autoDispatch?.enabled === false} onChange={(event) => setAutoDispatch('waitMinutes', event.target.value)} /></Field>
        </div>
      </section>

      <Alert>{error}</Alert>
      <div className="flex justify-end"><button type="submit" className="btn btn-primary" disabled={saving}>{saving ? <><Spinner /> Saving</> : 'Save settings'}</button></div>
    </form>
  );
}

// ------------------------------------------------------------------ knowledge
const EMPTY_ITEM = { type: 'faq', question: '', answer: '', title: '', body: '', policyKind: 'other' };

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
}

function KnowledgeTab() {
  const { data, loading, error } = useLiveQuery(KNOWLEDGE, { interval: 15000 });
  const { confirm, toast } = useFeedback();
  const [item, setItem] = useState(EMPTY_ITEM);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState('');
  const items = data?.items || [];
  const summary = data?.summary || {};
  const set = (key, value) => setItem((current) => ({ ...current, [key]: value }));

  const save = async (event) => {
    event.preventDefault();
    setBusy('save');
    try {
      const body = item.type === 'faq' ? { type: 'faq', question: item.question, answer: item.answer } : item.type === 'policy' ? { type: 'policy', policyKind: item.policyKind, title: item.title, body: item.body } : { type: 'note', title: item.title, body: item.body };
      if (editing) await api.put(`${KNOWLEDGE}/${editing}`, body); else await api.post(KNOWLEDGE, body);
      setItem(EMPTY_ITEM);
      setEditing(null);
      revalidate(KNOWLEDGE);
      toast.success(editing ? 'Updated' : 'Added to the knowledge base');
    } catch (requestError) {
      toast.error(requestError.message);
    } finally {
      setBusy('');
    }
  };

  const upload = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast.error('Files must be under 5 MB'); return; }
    setBusy('upload');
    try {
      await api.post(`${KNOWLEDGE}/files`, { name: file.name, data: await readFile(file) });
      revalidate(KNOWLEDGE);
      toast.success(`${file.name} added`);
    } catch (requestError) {
      toast.error(requestError.message);
    } finally {
      setBusy('');
    }
  };

  const remove = async (target) => {
    if (!(await confirm({ title: 'Remove this from the knowledge base?', confirmLabel: 'Remove', tone: 'danger' }))) return;
    try { await api.del(`${KNOWLEDGE}/${target._id}`); revalidate(KNOWLEDGE); } catch (requestError) { toast.error(requestError.message); }
  };

  const resync = async () => {
    setBusy('resync');
    try { await api.post(`${KNOWLEDGE}/resync`, {}); toast.success('Re-indexing your profile, catalogue and documents'); window.setTimeout(() => revalidate(KNOWLEDGE), 6000); } catch (requestError) { toast.error(requestError.message); } finally { setBusy(''); }
  };

  const edit = (target) => {
    setEditing(target._id);
    setItem({ ...EMPTY_ITEM, ...target });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="grid gap-6">
      <section className="card">
        <div className="card-header">
          <div><h2 className="card-title">What the assistant knows</h2><p className="text-[12.5px] text-subtle">Your profile and {summary.services ?? 0} active catalogue items are included automatically. Add FAQs, policies and documents for everything else.</p></div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={resync} disabled={busy === 'resync'}>{busy === 'resync' ? <Spinner /> : <span className="material-symbols-outlined text-[18px]">sync</span>} Re-index</button>
        </div>
        <div className="flex flex-wrap gap-2 px-5 pb-5 text-[12.5px] sm:px-6">
          {[['FAQs', summary.faqs], ['Policies', summary.policies], ['Notes', summary.notes], ['Files', summary.files], ['Indexed passages', summary.chunks]].map(([label, value]) => (
            <span key={label} className="rounded-full bg-sunken px-3 py-1 text-muted"><b className="text-ink">{value ?? 0}</b> {label}</span>
          ))}
        </div>
      </section>

      <form onSubmit={save} className="card">
        <div className="card-header"><h2 className="card-title">{editing ? 'Edit entry' : 'Add knowledge'}</h2></div>
        <div className="grid gap-4 p-5 sm:p-6">
          {!editing && <Tabs tabs={[['faq', 'FAQ'], ['policy', 'Policy'], ['note', 'Note']]} value={item.type} onChange={(value) => set('type', value)} className="w-fit" />}
          {item.type === 'faq' ? (
            <>
              <Field label="Question"><input className="input" required maxLength={500} value={item.question} onChange={(event) => set('question', event.target.value)} placeholder="Do you give a warranty on gas refill?" /></Field>
              <Field label="Answer"><textarea className="textarea" required rows={3} maxLength={4000} value={item.answer} onChange={(event) => set('answer', event.target.value)} /></Field>
            </>
          ) : item.type === 'file' ? (
            <Field label="Title"><input className="input" required value={item.title} onChange={(event) => set('title', event.target.value)} /></Field>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
                <Field label="Title"><input className="input" required maxLength={200} value={item.title} onChange={(event) => set('title', event.target.value)} /></Field>
                {item.type === 'policy' && <Field label="Kind"><select className="select" value={item.policyKind} onChange={(event) => set('policyKind', event.target.value)}>{['delivery', 'cancellation', 'warranty', 'payment', 'returns', 'other'].map((kind) => <option key={kind} value={kind}>{kind[0].toUpperCase() + kind.slice(1)}</option>)}</select></Field>}
              </div>
              <Field label="Text"><textarea className="textarea" required rows={5} maxLength={20000} value={item.body} onChange={(event) => set('body', event.target.value)} /></Field>
            </>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className={`btn btn-ghost btn-sm cursor-pointer ${busy === 'upload' ? 'pointer-events-none opacity-60' : ''}`}>
              {busy === 'upload' ? <Spinner /> : <span className="material-symbols-outlined text-[18px]">upload_file</span>} Upload PDF, Word or text file
              <input type="file" className="sr-only" accept=".pdf,.docx,.txt,.md,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={upload} />
            </label>
            <span className="flex gap-2">
              {editing && <button type="button" className="btn btn-ghost" onClick={() => { setEditing(null); setItem(EMPTY_ITEM); }}>Cancel</button>}
              <button type="submit" className="btn btn-primary" disabled={busy === 'save'}>{busy === 'save' ? <Spinner /> : null}{editing ? 'Save' : 'Add'}</button>
            </span>
          </div>
        </div>
      </form>

      <section className="card">
        <div className="card-header"><h2 className="card-title">Entries</h2></div>
        {loading && !data ? <SkeletonRows rows={4} /> : error && !data ? <Alert className="m-5">{error.message}</Alert> : items.length ? (
          <ul className="divide-y divide-line">
            {items.map((entry) => (
              <li key={entry._id} className="flex items-start gap-3 px-5 py-3 sm:px-6">
                <span className="material-symbols-outlined mt-0.5 text-[20px] text-subtle">{{ faq: 'help', policy: 'gavel', note: 'sticky_note_2', file: 'description' }[entry.type]}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium">{entry.question || entry.title || entry.file?.name}</p>
                  <p className="line-clamp-2 text-[12.5px] text-muted">{entry.answer || entry.body || `${entry.file?.name || ''} · ${Math.round((entry.file?.size || 0) / 1024)} KB`}</p>
                  <p className="mt-0.5 text-[11.5px] text-subtle">
                    {entry.status === 'ready' ? `Ready · ${entry.chunkCount || 0} passage${entry.chunkCount === 1 ? '' : 's'}` : entry.status === 'failed' ? <span className="text-danger-fg">Failed: {entry.error || 'could not index'}</span> : 'Indexing…'}
                    {entry.origin && entry.origin !== 'manual' ? ` · from ${entry.origin}` : ''}
                  </p>
                </div>
                <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => edit(entry)} aria-label="Edit"><span className="material-symbols-outlined text-[18px]">edit</span></button>
                <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => remove(entry)} aria-label="Remove"><span className="material-symbols-outlined text-[18px]">delete</span></button>
              </li>
            ))}
          </ul>
        ) : <EmptyState icon="menu_book" title="No FAQs or documents yet">Start with the 5 questions customers ask most.</EmptyState>}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ gaps
function GapsTab() {
  const { data, loading } = useLiveQuery(GAPS);
  const { prompt, toast } = useFeedback();
  const gaps = data?.gaps || [];
  const answer = async (gap) => {
    const text = await prompt({ title: 'Answer this question', message: `“${gap.question}” · asked ${gap.count} time${gap.count === 1 ? '' : 's'}. Your answer becomes an FAQ the assistant uses from now on.`, label: 'Answer', multiline: true, confirmLabel: 'Save answer' });
    if (!text) return;
    try { await api.post(`${GAPS}/${gap._id}/answer`, { answer: text }); revalidate(GAPS); revalidate(KNOWLEDGE); toast.success('Saved as an FAQ'); } catch (error) { toast.error(error.message); }
  };
  const dismiss = async (gap) => {
    try { await api.post(`${GAPS}/${gap._id}/dismiss`, {}); revalidate(GAPS); } catch (error) { toast.error(error.message); }
  };
  return (
    <section className="card">
      <div className="card-header"><div><h2 className="card-title">Questions it could not answer</h2><p className="text-[12.5px] text-subtle">Answer them once and the assistant knows next time.</p></div></div>
      {loading && !data ? <SkeletonRows rows={3} /> : gaps.length ? (
        <ul className="divide-y divide-line">
          {gaps.map((gap) => (
            <li key={gap._id} className="flex flex-wrap items-center gap-3 px-5 py-3 sm:px-6">
              <div className="min-w-0 flex-1"><p className="text-[13.5px] font-medium">{gap.question}</p><p className="text-[12px] text-subtle">Asked {gap.count} time{gap.count === 1 ? '' : 's'} · last {new Date(gap.lastAskedAt).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}</p></div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => dismiss(gap)}>Dismiss</button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => answer(gap)}>Answer</button>
            </li>
          ))}
        </ul>
      ) : <EmptyState icon="task_alt" title="Nothing unanswered">Questions the assistant could not answer from your knowledge show up here.</EmptyState>}
    </section>
  );
}

// ------------------------------------------------------------------ test console
function TestTab() {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState(null);
  const { toast } = useFeedback();
  const ask = async (event) => {
    event.preventDefault();
    const value = question.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      const result = await api.post('/ai/test', { question: value, history: history.slice(-6) });
      setLast({ question: value, ...result });
      setQuestion('');
      if (result.answer) setHistory((current) => [...current, { role: 'user', content: value }, { role: 'assistant', content: result.answer }]);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <div className="card-header"><div><h2 className="card-title">Try your assistant</h2><p className="text-[12.5px] text-subtle">Ask what a customer would. Nothing is sent to customers.</p></div>{history.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setHistory([]); setLast(null); }}>New conversation</button>}</div>
      <div className="grid gap-4 p-5 sm:p-6">
        {history.length > 0 && (
          <div className="grid gap-2 rounded-xl bg-sunken/50 p-3 text-[13.5px]">
            {history.map((turn, index) => <p key={index} className={turn.role === 'user' ? 'text-right' : ''}><span className={`inline-block max-w-[85%] rounded-2xl px-3 py-1.5 ${turn.role === 'user' ? 'bg-brand text-white' : 'border border-line bg-surface'}`}>{turn.content}</span></p>)}
          </div>
        )}
        <form onSubmit={ask} className="flex gap-2">
          <input className="input" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="e.g. AC service kitne ki hai? / Do you deliver to DHA?" />
          <button type="submit" className="btn btn-primary" disabled={busy || !question.trim()}>{busy ? <Spinner /> : 'Ask'}</button>
        </form>
        {last && (
          <div className="grid gap-3 text-[13px]">
            {last.llm?.usable === false && <Alert tone="info" icon="info">{last.llm.message}</Alert>}
            {last.handoff && <p className="text-warning-fg">Would hand over to your team: {last.handoff.reason?.replace(/_/g, ' ')}</p>}
            {last.toolCalls?.length > 0 && <p className="text-muted">Looked up: {last.toolCalls.map((call) => call.name.replace(/_/g, ' ')).join(', ')}{last.latencyMs ? ` · ${(last.latencyMs / 1000).toFixed(1)} s` : ''}</p>}
            {last.guardrail && !last.guardrail.passed && <p className="text-warning-fg">Safety check stopped an answer: {last.guardrail.flags.join(', ')}</p>}
            <div>
              <p className="mb-1 font-semibold">What it read from your knowledge</p>
              {last.retrieval?.length ? last.retrieval.map((hit, index) => (
                <div key={index} className="mb-2 rounded-xl border border-line p-2.5"><p className="text-[11.5px] font-semibold uppercase tracking-wide text-subtle">{hit.type} · {hit.source}</p><p className="whitespace-pre-wrap text-muted">{hit.text}</p></div>
              )) : <p className="text-muted">Nothing relevant found. Add an FAQ for this question.</p>}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ privacy
function DataControls() {
  const { prompt, toast } = useFeedback();
  const [busy, setBusy] = useState('');
  const download = async () => {
    setBusy('export');
    try {
      const result = await api.get('/ai/data/export');
      const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }));
      const link = Object.assign(document.createElement('a'), { href: url, download: `dastak-ai-data-${new Date().toISOString().slice(0, 10)}.json` });
      link.click();
      URL.revokeObjectURL(url);
    } catch (requestError) { toast.error(requestError.message); } finally { setBusy(''); }
  };
  const erase = async () => {
    const typed = await prompt({ title: 'Erase all AI data?', message: 'This deletes your knowledge base, unanswered questions, AI usage history and AI details on chats, and turns the assistant off. Your chats stay. Type ERASE to confirm.', confirmLabel: 'Erase', tone: 'danger', placeholder: 'ERASE' });
    if (!typed) return;
    setBusy('erase');
    try { await api.post('/ai/data/erase', { confirm: typed, scope: 'all' }); toast.success('AI data erased'); revalidate(SETTINGS); revalidate(KNOWLEDGE); }
    catch (requestError) { toast.error(requestError.message); } finally { setBusy(''); }
  };
  return (
    <section className="card">
      <div className="card-header"><div><h2 className="card-title">Your AI data</h2><p className="text-[12.5px] text-subtle">Download everything the assistant keeps for your business, or erase it. Usage records are deleted automatically after about 13 months.</p></div></div>
      <div className="flex flex-wrap gap-2 p-5 sm:p-6">
        <button type="button" className="btn btn-secondary btn-sm" onClick={download} disabled={Boolean(busy)}>{busy === 'export' ? <Spinner /> : null}Download AI data</button>
        <button type="button" className="btn btn-danger btn-sm" onClick={erase} disabled={Boolean(busy)}>{busy === 'erase' ? <Spinner /> : null}Erase AI data</button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ plan invoices
function PlanInvoices() {
  const { toast } = useFeedback();
  const { data, error } = useLiveQuery('/company/billing/invoices');
  if (error?.status === 403) return null; // team members: owners and managers only
  const download = async (invoice) => {
    try {
      const token = getActiveSessionToken();
      const response = await fetch(buildUrl(`/company/billing/invoices/${invoice.id}/pdf`), { credentials: 'include', headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!response.ok) throw new Error('Could not download the invoice');
      const url = URL.createObjectURL(await response.blob());
      Object.assign(document.createElement('a'), { href: url, download: `${invoice.number}.pdf` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (requestError) { toast.error(requestError.message); }
  };
  const invoices = data?.invoices || [];
  return (
    <section className="card">
      <div className="card-header"><div><h2 className="card-title">Plan invoices</h2><p className="text-[12.5px] text-subtle">One invoice a month on Pro and Business plans. Pay by bank transfer, JazzCash or Easypaisa and quote the invoice number.</p></div></div>
      <div className="p-5 sm:p-6">
        {!data ? <SkeletonRows rows={2} /> : invoices.length ? (
          <ul className="divide-y divide-line">
            {invoices.map((invoice) => (
              <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium">{invoice.number} · {invoice.period}</p>
                  <p className="text-[12.5px] text-subtle">{invoice.planLabel} · PKR {Number(invoice.totalPKR).toLocaleString('en-PK')} · {invoice.status === 'paid' ? 'Paid' : invoice.status === 'void' ? 'Void' : `Due ${new Date(invoice.dueAt).toLocaleDateString('en-PK')}`}</p>
                </div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => download(invoice)}>Download PDF</button>
              </li>
            ))}
          </ul>
        ) : <p className="text-[13px] text-muted">No invoices yet. The Free plan is never invoiced.</p>}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ usage
function UsageTab({ data }) {
  const { data: analytics } = useLiveQuery('/ai/analytics?days=30');
  const { data: digest } = useLiveQuery('/ai/digest');
  const usage = data.usage || {};
  const plan = data.plan || {};
  const nearLimit = usage.limit && usage.used >= usage.limit * 0.8;
  const tiles = [
    ['AI replies this month', `${usage.used ?? 0} / ${usage.limit ?? '—'}`],
    ['AI replies (30 days)', analytics?.aiMessages ?? '—'],
    ['Handed to your team', analytics?.handoffs ?? '—'],
    ['Away messages', analytics?.awayMessages ?? '—'],
    ['Helpful / not helpful', analytics ? `${analytics.feedback.up} / ${analytics.feedback.down}` : '—'],
    ['Model calls this month', usage.calls ?? 0],
  ];
  return (
    <div className="grid gap-6">
      <section className="card p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[12px] text-subtle">Your Dastak plan</p>
            <p className="mt-1 text-xl font-semibold">{plan.label || 'Free'}{plan.pricePKR ? <span className="ml-2 text-[13px] font-normal text-subtle">PKR {Number(plan.pricePKR).toLocaleString('en-PK')} / month</span> : null}</p>
            <p className="mt-1 text-[13px] text-muted">{plan.aiReplies ?? usage.limit} AI replies a month · {plan.knowledgeItems ?? '—'} knowledge items · {plan.staffSeats ?? '—'} staff seats</p>
          </div>
          {plan.tier !== 'business' && <a className="btn btn-secondary btn-sm" href="/contact">Ask about upgrading</a>}
        </div>
        {nearLimit && <p className="mt-3 text-[13px] text-warning-fg">You have used {usage.used} of {usage.limit} AI replies this month. When the limit is reached, new chats go straight to your team until next month.</p>}
        {data.suspended && <p className="mt-3 text-[13px] text-danger-fg">Dastak support has paused AI for your business. Your team still gets every chat.</p>}
      </section>
      <section className="grid gap-3 sm:grid-cols-3">
        {tiles.map(([label, value]) => <div key={label} className="card p-4"><p className="text-[12px] text-subtle">{label}</p><p className="mt-1 text-xl font-semibold">{value}</p></div>)}
      </section>
      <section className="card">
        <div className="card-header"><div><h2 className="card-title">Today's digest preview</h2><p className="text-[12.5px] text-subtle">What the daily digest would say right now.</p></div></div>
        <div className="p-5 sm:p-6">
          {digest ? <><p className="font-semibold">{digest.title}</p><ul className="mt-2 list-disc space-y-1 pl-5 text-[13.5px] text-muted">{digest.lines.map((line) => <li key={line}>{line}</li>)}</ul></> : <SkeletonRows rows={3} />}
        </div>
      </section>
      <PlanInvoices />
      <DataControls />
      <p className="text-[12px] text-subtle">AI runs on free tiers (Groq, with Gemini as a backup for staff tools). Monthly reply limit protects the free quota; the team always gets the chat when it is reached.</p>
    </div>
  );
}

export default function CompanyAssistant() {
  usePageChrome({ title: 'AI assistant', subtitle: 'Let the assistant answer customers when your team is busy or closed.' });
  const { data, loading, error } = useLiveQuery(SETTINGS);
  const { data: gapsData } = useLiveQuery(GAPS);
  const [tab, setTab] = useState('settings');
  if (loading && !data) return <div className="card"><SkeletonRows rows={6} /></div>;
  if (error && !data) return <Alert>{error.message}</Alert>;
  const platform = data.platform || {};
  const openGaps = gapsData?.gaps?.length || 0;
  return (
    <div className="mx-auto grid max-w-4xl gap-5">
      {!(platform.enabled && platform.providerReady) && (
        <Alert tone="info" icon="info">Full AI answers are not switched on for this Dastak server yet (no AI key). Until then, with the assistant on, customers get your away message plus answers taken straight from your catalogue, hours, delivery details and knowledge base for simple questions (prices, timings, areas, their booking status).</Alert>
      )}
      <Tabs value={tab} onChange={setTab} className="w-fit" tabs={[['settings', 'Settings'], ['knowledge', 'Knowledge'], ['gaps', 'Unanswered', openGaps], ['test', 'Test'], ['usage', 'Usage']]} />
      {tab === 'settings' && <SettingsTab key={data.settings?.updatedAt || 'settings'} data={data} />}
      {tab === 'knowledge' && <KnowledgeTab />}
      {tab === 'gaps' && <GapsTab />}
      {tab === 'test' && <TestTab />}
      {tab === 'usage' && <UsageTab data={data} />}
    </div>
  );
}
