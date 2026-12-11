import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import api from '../../services/api';
import AiText from '../common/AiText';

const SHORTCUTS = [
  'Who should handle the latest pending booking?',
  'Which staff are overloaded today?',
  'Summarize revenue and job stats',
  'Which customers are waiting for a reply?',
  'Draft replies to my unanswered low reviews',
];

// What each proposed action does, in words, and what the button says.
function describeAction(data) {
  switch (data.actionType) {
    case 'UPDATE_STATUS': return { text: <>Move <b>{data.bookingReference}</b> from {data.currentStatus} to <b>{data.status}</b>?</>, button: 'Confirm status change', done: 'Updated' };
    case 'REPLY_REVIEW': return { text: <>Post this reply to a {data.rating}★ review?</>, button: 'Post reply', done: 'Posted' };
    default: return { text: <>Assign <b>{data.technicianName}</b> to <b>{data.bookingReference}</b>?</>, button: 'Confirm assignment', done: 'Assigned' };
  }
}

function actionBody(data) {
  if (data.actionType === 'UPDATE_STATUS') return { actionType: data.actionType, bookingId: data.bookingId, status: data.status };
  if (data.actionType === 'REPLY_REVIEW') return { actionType: data.actionType, reviewId: data.reviewId, reply: data.reply };
  return { actionType: data.actionType, bookingId: data.bookingId, technicianId: data.technicianId || data.recommendedTechnicianId };
}

function ActionCard({ data, busy, onRun, onEdit }) {
  const copy = describeAction(data);
  return (
    <div className="mt-3 rounded-xl border border-brand-line bg-brand-soft/60 p-3">
      <p className="text-[12.5px] text-brand-fg">{copy.text}</p>
      {data.actionType === 'REPLY_REVIEW' && (
        <>
          {data.comment && <p className="mt-1.5 text-[12px] italic text-muted">“{data.comment}”</p>}
          <textarea className="textarea mt-2 min-h-[84px] text-[13px]" value={data.reply} disabled={data.done} onChange={(event) => onEdit({ ...data, reply: event.target.value })} aria-label="Review reply" />
        </>
      )}
      <button type="button" disabled={busy || data.done || (data.actionType === 'REPLY_REVIEW' && !data.reply?.trim())} onClick={() => onRun(data)} className="btn btn-primary btn-sm mt-2.5 w-full">
        {data.done ? copy.done : busy ? 'Working…' : copy.button}
      </button>
    </div>
  );
}

const GREETING = { role: 'assistant', text: 'I can read your live bookings, staff, stock, reviews and revenue. Ask about workloads, dispatch, waiting customers or performance. I can also assign staff, change a booking status or reply to a review, always after you confirm.', data: null };

export default function CopilotDrawer({ isOpen, onClose }) {
  const [messages, setMessages] = useState([GREETING]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const bottomRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [messages, loading]);
  // onClose may be a new function on each parent render; keep focus put while typing.
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
  useEffect(() => {
    if (!isOpen) return undefined;
    window.setTimeout(() => inputRef.current?.focus(), 60);
    const onKey = (event) => { if (event.key === 'Escape') onCloseRef.current?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen]);

  const send = async (custom) => {
    const text = (custom || input).trim();
    if (!text || loading) return;
    setMessages((list) => [...list, { role: 'user', text }]);
    if (!custom) setInput('');
    setLoading(true);
    try {
      // The last few turns give the Copilot context for follow-up questions.
      const history = messages.slice(1).filter((message) => !message.error).slice(-6).map((message) => ({ role: message.role, content: message.text }));
      const response = await api.post('/copilot/query', { prompt: text, history });
      const cards = response.data?.proposals?.length ? response.data.proposals : response.data?.actionRequired ? [response.data] : [];
      setMessages((list) => [...list, { role: 'assistant', text: response.reply, data: response.data, cards }]);
    } catch (requestError) {
      setMessages((list) => [...list, { role: 'assistant', text: `I couldn't complete that: ${requestError.message}`, data: null, error: true }]);
    } finally {
      setLoading(false);
    }
  };

  const updateCard = (index, cardIndex, next) => setMessages((list) => list.map((message, messageIndex) => {
    if (messageIndex !== index) return message;
    const cards = [...(message.cards || [])];
    cards[cardIndex] = next;
    return { ...message, cards };
  }));

  const runAction = async (data, index, cardIndex) => {
    if (!data || actionBusy) return;
    setActionBusy(true);
    try {
      const response = await api.post('/copilot/action', actionBody(data));
      const done = response.message || (data.actionType === 'UPDATE_STATUS' ? `${data.bookingReference} is now ${response.booking?.status || data.status}.` : data.actionType === 'REPLY_REVIEW' ? 'Your reply is posted.' : 'Done.');
      updateCard(index, cardIndex, { ...data, done: true });
      setMessages((list) => [...list, { role: 'assistant', text: done, data: null, success: true }]);
    } catch (requestError) {
      setMessages((list) => [...list, { role: 'assistant', text: `The action failed: ${requestError.message}`, data: null, error: true }]);
    } finally {
      setActionBusy(false);
    }
  };

  return createPortal(
    <div className={`fixed inset-0 z-[150] ${isOpen ? '' : 'pointer-events-none'}`} aria-hidden={!isOpen}>
      <div className={`absolute inset-0 bg-navy/30 backdrop-blur-[2px] transition-opacity duration-200 dark:bg-black/50 ${isOpen ? 'opacity-100' : 'opacity-0'}`} onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label="AI Copilot" className={`absolute inset-y-0 right-0 flex w-full max-w-[440px] flex-col border-l border-line bg-raised shadow-pop transition-transform duration-300 ease-out ${isOpen ? 'translate-x-0' : 'translate-x-full'}`}>
        <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-brand to-accent text-white shadow-glow"><span className="material-symbols-outlined icon-fill">auto_awesome</span></span>
            <div>
              <p className="text-[15px] font-semibold">Operations Copilot</p>
              <p className="text-[12px] text-subtle">Answers from your live workspace data</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-icon btn-sm" aria-label="Close copilot"><span className="material-symbols-outlined">close</span></button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5">
          {messages.map((message, index) => (
            <div key={index} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[88%] rounded-2xl px-4 py-3 text-[13.5px] leading-6 ${message.role === 'user' ? 'rounded-br-md bg-brand text-white' : message.error ? 'rounded-bl-md border border-danger-line bg-danger-soft text-danger-fg' : message.success ? 'rounded-bl-md border border-success-line bg-success-soft text-success-fg' : 'rounded-bl-md border border-line bg-surface text-ink'}`}>
                {message.role === 'assistant' ? <AiText text={message.text} /> : <p className="whitespace-pre-line">{message.text}</p>}
                {(message.cards || []).map((card, cardIndex) => (
                  <ActionCard key={cardIndex} data={card} busy={actionBusy} onRun={(data) => runAction(data, index, cardIndex)} onEdit={(next) => updateCard(index, cardIndex, next)} />
                ))}
              </div>
            </div>
          ))}
          {loading && (
            <div className="flex items-center gap-2 text-[12.5px] text-subtle">
              <span className="flex gap-1">{[0, 1, 2].map((dot) => <span key={dot} className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" style={{ animationDelay: `${dot * 150}ms` }} />)}</span>
              Reading your workspace
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        <div className="border-t border-line px-5 pb-5 pt-3">
          <div className="hide-scrollbar mb-3 flex gap-2 overflow-x-auto">
            {SHORTCUTS.map((shortcut) => <button key={shortcut} type="button" onClick={() => send(shortcut)} disabled={loading} className="chip h-8 text-[12.5px]">{shortcut}</button>)}
          </div>
          <form onSubmit={(event) => { event.preventDefault(); send(); }} className="flex items-center gap-2">
            <input ref={inputRef} className="input" value={input} onChange={(event) => setInput(event.target.value)} placeholder="Ask about dispatch, staff or revenue" />
            <button type="submit" disabled={!input.trim() || loading} className="btn btn-primary btn-icon h-11 w-11 shrink-0" aria-label="Send"><span className="material-symbols-outlined">arrow_upward</span></button>
          </form>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
