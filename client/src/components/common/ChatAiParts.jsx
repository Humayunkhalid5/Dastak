import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../services/api';
import { ROUTES } from '../../constants';
import { useFeedback } from '../../hooks/useFeedback';
import { Spinner } from '../ui';

// AI pieces of the chat (Phases 1, 2 and 4): the status banner, the AI chip,
// the booking-draft card, staff feedback and the summary panel.

export function AiChip({ companyName }) {
  return (
    <span className="mb-1 inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[10.5px] font-semibold text-brand-fg">
      <span aria-hidden="true">✦</span> AI assistant{companyName ? ` · ${companyName}` : ''}
    </span>
  );
}

const BANNERS = {
  team_online: { icon: 'support_agent', tone: 'text-success', text: () => 'The team is online.' },
  ai_answering: { icon: 'auto_awesome', tone: 'text-brand', text: (state) => `The AI assistant is answering for now.${state.expectedBy ? ` The team is back ${state.expectedBy}.` : ''}` },
  waiting_for_person: { icon: 'person_raised_hand', tone: 'text-warning', text: (state) => `Waiting for a person from the team${state.expectedBy ? `, back ${state.expectedBy}` : ''}.` },
};

/** One line under the thread header saying who is answering. */
export function AiBanner({ role, state, bookingId, onChanged }) {
  const { toast } = useFeedback();
  const [busy, setBusy] = useState('');
  if (!state) return null;
  const banner = BANNERS[state.banner];
  const run = async (key, path, done) => {
    setBusy(key);
    try {
      await api.post(`/chats/${bookingId}/${path}`, {});
      toast.success(done);
      onChanged?.();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy('');
    }
  };

  if (role === 'customer') {
    const canAsk = state.assistantOn && !['handoff_pending', 'paused', 'human'].includes(state.mode) && !state.teamOnline;
    if (!banner && !canAsk) return null;
    return (
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-sunken/60 px-4 py-2 text-[12.5px]">
        {banner && <span className={`material-symbols-outlined text-[16px] ${banner.tone}`}>{banner.icon}</span>}
        <span className="min-w-0 flex-1 text-muted">{banner?.text(state)}</span>
        {canAsk && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy === 'handoff'} onClick={() => run('handoff', 'handoff', 'The team has been asked to reply.')}>
            {busy === 'handoff' ? <Spinner /> : <span className="material-symbols-outlined text-[16px]">person</span>} Talk to a person
          </button>
        )}
      </div>
    );
  }

  if (!state.assistantOn && state.mode !== 'handoff_pending') return null;
  const label = {
    handoff_pending: `Needs you${state.handoff?.reason ? ` (${String(state.handoff.reason).replace(/_/g, ' ')})` : ''}`,
    paused: 'AI paused in this chat',
    human: 'You are answering; AI stays quiet',
    ai: 'AI assistant is handling this chat',
    idle: state.teamOnline ? 'Team online; AI waits' : 'AI will answer new messages',
  }[state.mode];
  return (
    <div className={`flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-[12.5px] ${state.mode === 'handoff_pending' ? 'bg-warning-soft/60' : 'bg-sunken/60'}`}>
      <span className={`material-symbols-outlined text-[16px] ${state.mode === 'handoff_pending' ? 'text-warning' : 'text-brand'}`}>{state.mode === 'handoff_pending' ? 'person_raised_hand' : 'auto_awesome'}</span>
      <span className="min-w-0 flex-1 text-muted">
        <span className="font-medium text-ink">{label}</span>
        {state.handoff?.summary ? ` · ${state.handoff.summary}` : ''}
      </span>
      {state.mode === 'handoff_pending' && (
        <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(busy)} onClick={() => run('resolve', 'handoff/resolve', 'The AI assistant can continue.')}>Let AI continue</button>
      )}
      {state.mode === 'paused'
        ? <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(busy)} onClick={() => run('resume', 'ai/resume', 'AI resumed in this chat.')}>{busy === 'resume' ? <Spinner /> : <span className="material-symbols-outlined text-[16px]">play_arrow</span>} Resume AI</button>
        : <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(busy)} onClick={() => run('pause', 'ai/pause', 'AI paused in this chat.')}>{busy === 'pause' ? <Spinner /> : <span className="material-symbols-outlined text-[16px]">pause</span>} Pause AI</button>}
    </div>
  );
}

/** "Book this" card for a booking the AI prepared. Nothing is booked until the customer confirms. */
export function BookingDraftCard({ draft, role, companyId }) {
  const navigate = useNavigate();
  if (!draft?.serviceName) return null;
  const details = [draft.preferredTime && `Preferred time: ${draft.preferredTime}`, draft.notes].filter(Boolean).join('\n');
  return (
    <div className="mt-2 rounded-xl border border-line bg-sunken/70 p-3 text-ink">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-subtle">Booking draft</p>
      <p className="mt-0.5 text-[14px] font-semibold">{draft.serviceName}{draft.quantity > 1 ? ` × ${draft.quantity}` : ''}</p>
      {draft.pricePKR !== undefined && draft.pricePKR !== null && <p className="text-[13px] text-muted">PKR {Number(draft.pricePKR).toLocaleString('en-PK')}{draft.quantity > 1 ? ' each' : ''}</p>}
      {draft.preferredTime && <p className="text-[12.5px] text-muted">{draft.preferredTime}</p>}
      {role === 'customer'
        ? <button type="button" className="btn btn-primary btn-sm mt-2" onClick={() => navigate(ROUTES.customizeBooking, { state: { companyId, service: draft.serviceName, problemDetails: details } })}>Book this</button>
        : <p className="mt-1 text-[11.5px] text-subtle">The customer confirms this in the normal booking form.</p>}
    </div>
  );
}

/** Staff controls on an AI message: rate it, or correct it and save the answer to the knowledge base. */
export function AiMessageTools({ message, onUpdated }) {
  const { prompt, toast } = useFeedback();
  const [rating, setRating] = useState(message.feedback?.rating || '');
  const rate = async (value) => {
    setRating(value);
    try {
      await api.post(`/chats/messages/${message._id}/feedback`, { rating: value });
    } catch (error) {
      setRating(message.feedback?.rating || '');
      toast.error(error.message);
    }
  };
  const correct = async () => {
    const correctedText = await prompt({
      title: 'Correct this answer',
      message: 'Your answer is saved to the AI knowledge base as an FAQ, so the assistant answers it this way next time. The message already sent is not changed.',
      label: 'Correct answer', multiline: true, defaultValue: message.text, confirmLabel: 'Save to knowledge',
    });
    if (!correctedText) return;
    try {
      await api.post(`/ai/messages/${message._id}/correct`, { correctedText });
      setRating('down');
      toast.success('Saved to the knowledge base.');
      onUpdated?.();
    } catch (error) {
      toast.error(error.message);
    }
  };
  const meta = message.aiMeta || {};
  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-1 text-[11px] text-subtle">
      {meta.sources?.length > 0 && <span title={meta.sources.map((source) => source.title).join(', ')}>{meta.sources.length} source{meta.sources.length === 1 ? '' : 's'}</span>}
      {meta.guardrail && meta.guardrail.passed === false && <span className="text-warning">guardrail</span>}
      <button type="button" className={`rounded px-1 ${rating === 'up' ? 'text-success' : 'hover:text-ink'}`} onClick={() => rate('up')} aria-label="Good answer"><span className="material-symbols-outlined text-[15px]">thumb_up</span></button>
      <button type="button" className={`rounded px-1 ${rating === 'down' ? 'text-danger' : 'hover:text-ink'}`} onClick={() => rate('down')} aria-label="Bad answer"><span className="material-symbols-outlined text-[15px]">thumb_down</span></button>
      <button type="button" className="rounded px-1 hover:text-ink" onClick={correct}>Edit answer</button>
    </div>
  );
}

/** Collapsible AI summary for long threads (company side). */
export function ChatSummary({ bookingId, messageCount }) {
  const { toast } = useFeedback();
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);
  if (messageCount < 6) return null;
  const load = async (refresh = false) => {
    setOpen(true);
    setLoading(true);
    try {
      const result = await api.get(`/chats/${bookingId}/summary${refresh ? '?refresh=1' : ''}`);
      setSummary(result);
    } catch (error) {
      toast.error(error.message);
      setOpen(false);
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="border-b border-line bg-surface px-4 py-2 text-[12.5px]">
      {!open ? (
        <button type="button" className="inline-flex items-center gap-1 font-medium text-brand-fg hover:underline" onClick={() => load(false)}>
          <span className="material-symbols-outlined text-[16px]">summarize</span> Summarise this chat
        </button>
      ) : loading ? <span className="inline-flex items-center gap-2 text-muted"><Spinner /> Summarising…</span> : (
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-ink">Summary</span>
            <span className="flex gap-1">
              {summary?.stale && <button type="button" className="btn btn-ghost btn-sm" onClick={() => load(true)}>Update</button>}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Hide</button>
            </span>
          </div>
          <p className="mt-1 whitespace-pre-wrap text-muted">{summary?.summary || summary?.note || 'No summary yet.'}</p>
        </div>
      )}
    </div>
  );
}
