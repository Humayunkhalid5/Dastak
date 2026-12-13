import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../services/api';
import { useLiveQuery, revalidate, setQueryData } from '../../hooks/useLiveQuery';
import { useLiveEvent, useRealtime } from '../../hooks/useRealtime';
import { useFeedback } from '../../hooks/useFeedback';
import { Avatar, EmptyState, Skeleton, StatusBadge, Spinner } from '../ui';
import { AiBanner, AiChip, AiMessageTools, BookingDraftCard, ChatSummary } from './ChatAiParts';
import AiText from './AiText';
import { Attachment, OfferCard, OfferModal, VoiceRecorder } from './ChatMediaParts';
import { compressImage } from '../../utils/media';

const CONVERSATIONS = '/chats/conversations';

function dayLabel(value) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

function shortTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('en-PK', { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString('en-PK', { day: 'numeric', month: 'short' });
}

/**
 * Two-pane messaging used by both portals.
 * role: 'customer' | 'company' — whose messages appear on the right.
 * resolveInitial(conversations) may return a booking id to open first.
 */
export default function ChatWorkspace({ role, resolveInitial, preparing = false, emptyAction }) {
  const { data, loading, error } = useLiveQuery(CONVERSATIONS, { events: ['chat:message', 'booking:created', 'booking:updated'] });

  const conversations = useMemo(() => data?.conversations || [], [data]);
  const [activeId, setActiveId] = useState('');
  const [mobileThread, setMobileThread] = useState(false);
  const [filter, setFilter] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [inbox, setInbox] = useState('all');
  const [aiTyping, setAiTyping] = useState('');
  const [suggesting, setSuggesting] = useState(false);
  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const photoRef = useRef(null);
  const [offerOpen, setOfferOpen] = useState(false);
  const lastTypingPing = useRef(0);
  const { socket } = useRealtime() || {};
  const { toast } = useFeedback();
  // Team chat assignment (company side only).
  const { data: team } = useLiveQuery(role === 'company' ? '/team' : null);
  const myId = String(team?.me?._id || '');
  const teamMembers = (team?.members || []).filter((member) => member.status === 'active');

  if (!activeId && conversations.length) {
    const initial = resolveInitial?.(conversations);
    if (initial) { setActiveId(initial); setMobileThread(true); } else setActiveId(conversations[0].booking._id);
  }

  const active = conversations.find((item) => item.booking._id === activeId)?.booking;
  const messagesKey = activeId ? `/chats/${activeId}/messages` : null;
  const { data: thread, loading: threadLoading } = useLiveQuery(messagesKey, { events: [], keepPrevious: false });
  const messages = thread?.messages || [];
  // An offer was booked or withdrawn: refresh the open thread so its card shows that.
  useLiveEvent('offer:updated', () => { if (messagesKey) revalidate(messagesKey); });
  const aiStateKey = activeId ? `/chats/${activeId}/ai-state` : null;
  const { data: aiData } = useLiveQuery(aiStateKey, { events: ['ai:state', 'ai:handoff'], keepPrevious: false });
  const aiState = aiData?.state;
  const [writingOff, setWritingOff] = useState(false);
  // Off only when Dastak support paused AI for this business.
  const writingHelpOff = writingOff || aiData?.writingHelp === false;

  // "AI assistant is typing…" while a reply is being written.
  useLiveEvent('ai:status', (payload) => {
    if (!payload?.bookingId) return;
    setAiTyping((current) => (payload.status === 'typing' ? payload.bookingId : current === payload.bookingId ? '' : current));
  });
  useLiveEvent(['ai:state', 'ai:handoff'], () => revalidate(CONVERSATIONS));

  // Opening a thread marks it read on the server; refresh the unread badges.
  useEffect(() => { if (thread) revalidate(CONVERSATIONS); }, [thread]);

  useLiveEvent('chat:message', (message) => {
    const bookingId = String(message?.booking?._id || message?.booking || '');
    if (!bookingId) return;
    const key = `/chats/${bookingId}/messages`;
    setQueryData(key, (current) => (current && !current.messages.some((item) => item._id === message._id) ? { ...current, messages: [...current.messages, message] } : current));
    if (bookingId === String(activeId)) revalidate(key);
    if (message?.senderRole === 'ai' || message?.senderRole === 'system') setAiTyping((current) => (current === bookingId ? '' : current));
  });

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTo({ top: node.scrollHeight, behavior: messages.length > 30 ? 'auto' : 'smooth' });
  }, [messages.length, activeId]);

  const counterpart = (booking) => (role === 'customer' ? booking?.company?.name || 'Company' : booking?.customerName || 'Customer');
  const counterpartLogo = (booking) => (role === 'customer' ? booking?.company?.logo : '');

  const needsYou = conversations.filter((item) => item.aiMode === 'handoff_pending').length;
  const visible = conversations
    .filter((item) => inbox !== 'needs' || item.aiMode === 'handoff_pending')
    .filter((item) => inbox !== 'mine' || String(item.booking.chatAssignee || '') === myId)
    .filter((item) => inbox !== 'open' || !item.booking.chatAssignee)
    .filter((item) => inbox !== 'ai' || item.aiMode === 'ai' || item.lastMessage?.senderRole === 'ai')
    .filter((item) => inbox !== 'unread' || item.unreadCount > 0)
    .filter(({ booking }) => !filter || `${counterpart(booking)} ${booking.reference} ${booking.serviceSnapshot?.name}`.toLowerCase().includes(filter.toLowerCase()))
    // Chats waiting for a person always sit at the top (stable sort keeps recency within each group).
    .sort((a, b) => Number(b.aiMode === 'handoff_pending') - Number(a.aiMode === 'handoff_pending'));

  // Staff typing keeps the AI from answering over them (server holds the reply).
  const onType = (value) => {
    setText(value);
    if (role !== 'company' || !socket || !activeId) return;
    if (Date.now() - lastTypingPing.current > 3000) {
      lastTypingPing.current = Date.now();
      socket.emit('typing', activeId);
    }
  };

  const suggest = async () => {
    if (!activeId || suggesting || writingHelpOff) return;
    setSuggesting(true);
    try {
      const { suggestion } = await api.post(`/chats/${activeId}/suggest-reply`, {});
      if (suggestion) { setText(suggestion); inputRef.current?.focus(); }
    } catch (requestError) {
      if (requestError.code === 'ai_suspended') setWritingOff(true);
      else toast.error(requestError.message);
    } finally {
      setSuggesting(false);
    }
  };

  const append = (message) => setQueryData(messagesKey, (current) => (current && !current.messages.some((item) => item._id === message._id) ? { ...current, messages: [...current.messages, message] } : current));

  const send = async (event) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || !activeId || sending) return;
    setSending(true);
    setSendError('');
    setText('');
    try {
      const { message } = await api.post(`/chats/${activeId}/messages`, { text: value });
      append(message);
    } catch (requestError) {
      setSendError(requestError.message);
      setText(value);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  // A photo or a voice note, with whatever is typed as its caption.
  const sendAttachment = async (body) => {
    if (!activeId || sending) return;
    setSending(true);
    setSendError('');
    const caption = text.trim();
    try {
      const { message } = await api.post(`/chats/${activeId}/messages`, { ...body, text: caption });
      if (caption) setText('');
      append(message);
    } catch (requestError) {
      setSendError(requestError.message);
    } finally {
      setSending(false);
    }
  };

  const pickPhoto = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try { await sendAttachment({ image: await compressImage(file) }); }
    catch (photoError) { setSendError(photoError.message); }
  };

  let lastDay = '';

  return (
    <div className="card grid grid-cols-[minmax(0,1fr)] h-[calc(100dvh-230px)] lg:h-[calc(100dvh-200px)] min-h-[560px] overflow-hidden md:grid-cols-[320px_minmax(0,1fr)]">
      <aside className={`min-h-0 flex-col border-r border-line ${mobileThread ? 'hidden md:flex' : 'flex'}`}>
        <div className="border-b border-line p-3">
          <label className="input-icon">
            <span className="material-symbols-outlined">search</span>
            <input className="input input-sm" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Search conversations" aria-label="Search conversations" />
          </label>
          {role === 'company' && (
            <div className="mt-2 flex flex-wrap gap-1 text-[12px]">
              {[['all', 'All'], ['needs', `Needs you${needsYou ? ` (${needsYou})` : ''}`], ['ai', 'AI handled'], ['unread', 'Unread'], ...(teamMembers.length > 1 ? [['mine', 'Mine'], ['open', 'Unassigned']] : [])].map(([key, label]) => (
                <button key={key} type="button" onClick={() => setInbox(key)} className={`rounded-full px-2.5 py-1 font-medium ${inbox === key ? 'bg-brand-soft text-brand-fg' : 'text-muted hover:bg-sunken'}`}>{label}</button>
              ))}
            </div>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading ? <div className="grid gap-4 p-4">{[0, 1, 2, 3].map((key) => <div key={key} className="flex gap-3"><Skeleton className="h-10 w-10 rounded-full" /><div className="grid flex-1 gap-2"><Skeleton className="h-3.5 w-2/3" /><Skeleton className="h-3 w-full" /></div></div>)}</div>
            : visible.length ? visible.map(({ booking, lastMessage, unreadCount, aiMode }) => {
              const selected = booking._id === activeId;
              return (
                <button key={booking._id} type="button" onClick={() => { setActiveId(booking._id); setMobileThread(true); setSendError(''); }} className={`flex w-full gap-3 border-b border-line px-4 py-3 text-left transition-colors ${selected ? 'bg-brand-soft/50' : 'hover:bg-sunken'}`}>
                  <Avatar name={counterpart(booking)} src={counterpartLogo(booking)} size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`truncate text-[13.5px] ${unreadCount ? 'font-bold text-ink' : 'font-semibold text-ink'}`}>{counterpart(booking)}</span>
                      <span className="shrink-0 text-[11px] text-subtle">{shortTime(lastMessage?.createdAt || booking.updatedAt)}</span>
                    </span>
                    <span className="flex items-center gap-1.5 truncate text-[12px] text-subtle">
                      <span className="truncate">{booking.serviceSnapshot?.name}</span>
                      {aiMode === 'handoff_pending' && <span className="shrink-0 rounded-full bg-warning-soft px-1.5 text-[10.5px] font-semibold text-warning-fg">Needs you</span>}
                      {aiMode === 'ai' && <span className="shrink-0 text-[10.5px] font-semibold text-brand-fg">✦ AI</span>}
                      {booking.channel === 'whatsapp' && <span className="shrink-0 rounded-full bg-success-soft px-1.5 text-[10.5px] font-semibold text-success-fg">WhatsApp</span>}
                      {aiMode === 'paused' && <span className="shrink-0 text-[10.5px] font-semibold text-subtle">AI paused</span>}
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <span className={`min-w-0 flex-1 truncate text-[12.5px] ${unreadCount ? 'font-medium text-ink' : 'text-muted'}`}>{lastMessage ? `${lastMessage.senderRole === role ? 'You: ' : lastMessage.senderRole === 'ai' ? 'AI: ' : ''}${lastMessage.text || (lastMessage.attachment?.kind === 'audio' ? '🎤 Voice note' : lastMessage.attachment?.kind === 'image' ? '📷 Photo' : lastMessage.offer ? 'Special offer' : '')}` : 'No messages yet'}</span>
                      {unreadCount > 0 && <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-brand px-1 text-[10.5px] font-bold text-white">{unreadCount > 9 ? '9+' : unreadCount}</span>}
                    </span>
                  </span>
                </button>
              );
            }) : <EmptyState icon="forum" title={filter ? 'No matches' : 'No conversations yet'} action={!filter && emptyAction}>{filter ? 'Try another name or reference.' : role === 'customer' ? 'Message any company from its profile, or from a booking.' : 'Customer messages about bookings will show up here.'}</EmptyState>}
          {error && !data && <p className="p-4 text-[13px] text-danger-fg">{error.message}</p>}
        </div>
      </aside>

      <section className={`min-h-0 min-w-0 flex-col ${mobileThread ? 'flex' : 'hidden md:flex'}`}>
        {active ? (
          <>
            <header className="flex items-center gap-3 border-b border-line px-4 py-3">
              <button type="button" className="btn btn-ghost btn-icon btn-sm md:hidden" onClick={() => setMobileThread(false)} aria-label="Back to conversations"><span className="material-symbols-outlined">arrow_back</span></button>
              <Avatar name={counterpart(active)} src={counterpartLogo(active)} size={38} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14.5px] font-semibold">{counterpart(active)}</p>
                <p className="truncate text-[12px] text-subtle">{active.serviceSnapshot?.name} · <span className="font-mono">{active.reference}</span></p>
              </div>
              {role === 'company' && teamMembers.length > 1 && (
                <select className="input h-8 w-auto max-w-[150px] py-0 text-[12.5px]" aria-label="Assign this chat" value={String(active.chatAssignee || '')}
                  onChange={async (event) => {
                    try { await api.post(`/chats/${activeId}/assign`, { userId: event.target.value || null }); revalidate(CONVERSATIONS); } catch (requestError) { toast.error(requestError.message); }
                  }}>
                  <option value="">Unassigned</option>
                  {teamMembers.map((member) => <option key={member._id} value={member._id}>{String(member._id) === myId ? 'Me' : member.name}{member.onDuty ? '' : ' (off duty)'}</option>)}
                </select>
              )}
              {active.serviceSnapshot?.category !== 'Inquiry' && <StatusBadge status={active.status} />}
            </header>
            <AiBanner role={role} state={aiState} bookingId={activeId} onChanged={() => { revalidate(aiStateKey); revalidate(CONVERSATIONS); }} />
            {role === 'company' && <ChatSummary key={activeId} bookingId={activeId} messageCount={messages.length} />}
            <div ref={scrollRef} className="min-h-0 flex-1 space-y-1 overflow-y-auto bg-sunken/40 px-4 py-5">
              {threadLoading ? <div className="grid gap-3">{[0, 1, 2].map((key) => <Skeleton key={key} className={`h-12 w-2/3 rounded-2xl ${key % 2 ? 'ml-auto' : ''}`} />)}</div>
                : messages.length ? messages.map((message) => {
                  const fromAi = message.senderRole === 'ai';
                  const system = message.senderRole === 'system';
                  // AI messages sit on the company side of the conversation.
                  const mine = message.senderRole === role || (role === 'company' && fromAi);
                  const day = dayLabel(message.createdAt);
                  const divider = day !== lastDay;
                  lastDay = day;
                  const time = new Date(message.createdAt).toLocaleTimeString('en-PK', { hour: 'numeric', minute: '2-digit' });
                  if (system) {
                    return (
                      <div key={message._id}>
                        {divider && <p className="my-3 text-center text-[11.5px] font-medium text-subtle">{day}</p>}
                        <div className="my-2 flex justify-center">
                          <p className="max-w-[85%] rounded-xl bg-sunken px-3 py-1.5 text-center text-[12.5px] text-muted">
                            <span className="material-symbols-outlined mr-1 align-[-3px] text-[14px]">{message.aiMeta?.kind === 'handoff' ? 'person_raised_hand' : 'schedule'}</span>
                            {message.text} <span className="text-[10.5px] text-subtle">· {time}</span>
                          </p>
                        </div>
                      </div>
                    );
                  }
                  const bubble = fromAi
                    ? `rounded-2xl border border-brand/25 bg-brand-soft/40 text-ink ${mine ? 'rounded-br-md' : 'rounded-bl-md'}`
                    : mine ? 'rounded-2xl rounded-br-md bg-brand text-white' : 'rounded-2xl rounded-bl-md border border-line bg-surface text-ink';
                  const lightText = mine && !fromAi;
                  return (
                    <div key={message._id}>
                      {divider && <p className="my-3 text-center text-[11.5px] font-medium text-subtle">{day}</p>}
                      <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[78%] px-3.5 py-2 text-[14px] leading-6 shadow-xs ${bubble}`}>
                          {fromAi && <AiChip companyName={role === 'customer' ? active.company?.name : ''} />}
                          <Attachment attachment={message.attachment} light={lightText} />
                          {fromAi ? <AiText text={message.text} className="whitespace-pre-wrap break-words" /> : message.text && !message.offer?._id && <p className="whitespace-pre-wrap break-words" data-no-translate>{message.text}</p>}
                          {message.offer?._id && <OfferCard offer={message.offer} role={role} companyId={active.company?._id || active.company} onChanged={() => revalidate(messagesKey)} />}
                          {message.bookingDraft?.serviceName && <BookingDraftCard draft={message.bookingDraft} role={role} companyId={active.company?._id || active.company} />}
                          <p className={`mt-0.5 text-right text-[10.5px] ${lightText ? 'text-white/70' : 'text-subtle'}`}>
                            {time}
                            {mine && !fromAi && <span className="material-symbols-outlined ml-1 align-[-3px] text-[13px]">{message.readAt ? 'done_all' : 'done'}</span>}
                          </p>
                          {fromAi && role === 'company' && <AiMessageTools message={message} />}
                        </div>
                      </div>
                    </div>
                  );
                }) : <EmptyState icon="waving_hand" title="Say hello">{role === 'customer' ? 'Ask about availability, pricing or the job details.' : 'Send an update to the customer.'}</EmptyState>}
            </div>
            {aiTyping === String(activeId) && (
              <p className="flex items-center gap-2 border-t border-line bg-sunken/40 px-4 py-1.5 text-[12px] text-muted"><Spinner className="h-3 w-3 text-brand" /> AI assistant is typing…</p>
            )}
            <form onSubmit={send} className="border-t border-line p-3">
              {sendError && <p className="mb-2 text-[12.5px] text-danger-fg">{sendError}</p>}
              {role === 'company' && (
                <div className="mb-2 flex flex-wrap justify-start gap-2">
                  <button type="button" onClick={suggest} disabled={suggesting || writingHelpOff} title={writingHelpOff ? 'AI features are paused' : undefined} className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[12px] font-medium text-brand-fg hover:bg-brand-soft/50 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent">
                    {suggesting ? <Spinner className="h-3 w-3" /> : <span aria-hidden="true">✦</span>} Suggest a reply
                  </button>
                  {active.customer && (
                    <button type="button" onClick={() => setOfferOpen(true)} className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[12px] font-medium text-brand-fg hover:bg-brand-soft/50">
                      <span className="material-symbols-outlined text-[15px]">local_offer</span> Special offer
                    </button>
                  )}
                  {writingHelpOff && <span className="self-center text-[11.5px] text-subtle">AI features are paused for this business by Dastak support.</span>}
                </div>
              )}
              <div className="flex items-end gap-1.5">
                <input ref={photoRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" capture="environment" className="hidden" onChange={pickPhoto} />
                <button type="button" onClick={() => photoRef.current?.click()} disabled={sending} className="btn btn-ghost btn-icon h-11 w-11 shrink-0" aria-label="Send a photo" title="Photo"><span className="material-symbols-outlined">photo_camera</span></button>
                <VoiceRecorder disabled={sending} onRecorded={({ dataUrl, durationSeconds }) => sendAttachment({ audio: dataUrl, durationSeconds })} />
                <textarea
                  ref={inputRef}
                  rows={1}
                  value={text}
                  onChange={(event) => onType(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(event); } }}
                  className="textarea max-h-32 min-h-[44px] resize-none py-2.5"
                  placeholder={`Message ${counterpart(active)}`}
                  aria-label="Message"
                  maxLength={2000}
                />
                <button type="submit" disabled={!text.trim() || sending} className="btn btn-primary btn-icon h-11 w-11 shrink-0" aria-label="Send">{sending ? <Spinner /> : <span className="material-symbols-outlined">send</span>}</button>
              </div>
            </form>
            {role === 'company' && <OfferModal open={offerOpen} onClose={() => setOfferOpen(false)} conversationId={activeId} customerName={counterpart(active)} onSent={(message) => message && append(message)} />}
          </>
        ) : (
          <div className="grid flex-1 place-items-center">
            {preparing ? <div className="grid justify-items-center gap-3 text-[13.5px] text-muted"><Spinner className="h-5 w-5 text-brand" />Opening conversation…</div> : <EmptyState icon="forum" title="Select a conversation" />}
          </div>
        )}
      </section>
    </div>
  );
}
