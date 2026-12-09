import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../services/api';
import { ROUTES } from '../../constants';
import { useFeedback } from '../../hooks/useFeedback';
import { useLiveQuery } from '../../hooks/useLiveQuery';
import { Modal, Spinner } from '../ui';
import { formatCurrency } from '../../utils/helpers';

const MAX_VOICE_SECONDS = 180;

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/;codecs=[^;,]*/i, ''));
  reader.onerror = () => reject(new Error('The voice note could not be read'));
  reader.readAsDataURL(blob);
});

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/**
 * Hold-free voice recorder: tap to start, tap again to send, or cancel.
 * onRecorded({ dataUrl, durationSeconds }) is called with the finished note.
 */
export function VoiceRecorder({ onRecorded, disabled }) {
  const { toast } = useFeedback();
  const [state, setState] = useState('idle'); // idle | recording
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef(null);
  const chunks = useRef([]);
  const started = useRef(0);
  const cancelled = useRef(false);
  const timer = useRef(0);

  useEffect(() => () => { window.clearInterval(timer.current); recorder.current?.stream?.getTracks().forEach((track) => track.stop()); }, []);

  const start = async () => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof window.MediaRecorder === 'undefined') {
      toast.error('Voice notes need a secure (https) page and a browser that can record audio.');
      return;
    }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { toast.error('Microphone permission was denied. Allow it in your browser settings to send voice notes.'); return; }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((candidate) => window.MediaRecorder.isTypeSupported?.(candidate)) || '';
    const media = new window.MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
    chunks.current = [];
    cancelled.current = false;
    media.ondataavailable = (event) => { if (event.data?.size) chunks.current.push(event.data); };
    media.onstop = async () => {
      window.clearInterval(timer.current);
      stream.getTracks().forEach((track) => track.stop());
      setState('idle');
      const duration = Math.min(MAX_VOICE_SECONDS, Math.round((Date.now() - started.current) / 1000));
      if (cancelled.current || !chunks.current.length) return;
      if (duration < 1) { toast.info('That voice note was too short.'); return; }
      const blob = new Blob(chunks.current, { type: (media.mimeType || type || 'audio/webm').split(';')[0] });
      try { onRecorded({ dataUrl: await blobToDataUrl(blob), durationSeconds: duration }); } catch (error) { toast.error(error.message); }
    };
    recorder.current = media;
    started.current = Date.now();
    setSeconds(0);
    media.start(1000);
    setState('recording');
    timer.current = window.setInterval(() => {
      const elapsed = (Date.now() - started.current) / 1000;
      setSeconds(elapsed);
      if (elapsed >= MAX_VOICE_SECONDS && media.state === 'recording') media.stop();
    }, 250);
  };

  const stop = (cancel = false) => {
    cancelled.current = cancel;
    if (recorder.current?.state === 'recording') recorder.current.stop();
  };

  if (state === 'recording') {
    return (
      <div className="flex h-11 flex-1 items-center gap-2 rounded-xl border border-danger-line bg-danger-soft/60 px-3 text-[13.5px]">
        <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-danger" />
        <span className="font-medium tabular-nums text-danger-fg">{clock(seconds)}</span>
        <span className="flex-1 truncate text-muted">Recording… up to 3 minutes</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => stop(true)}>Cancel</button>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => stop(false)}><span className="material-symbols-outlined">send</span>Send</button>
      </div>
    );
  }
  return (
    <button type="button" onClick={start} disabled={disabled} className="btn btn-ghost btn-icon h-11 w-11 shrink-0" aria-label="Record a voice note" title="Voice note">
      <span className="material-symbols-outlined">mic</span>
    </button>
  );
}

/** A photo or voice note inside a message bubble. */
export function Attachment({ attachment, light }) {
  if (!attachment?.url) return null;
  if (attachment.kind === 'image') {
    return (
      <a href={attachment.url} target="_blank" rel="noreferrer" className="mb-1 block overflow-hidden rounded-xl">
        <img src={attachment.url} alt="Photo sent in chat" loading="lazy" className="max-h-72 w-full max-w-[280px] object-cover" />
      </a>
    );
  }
  if (attachment.kind === 'audio') {
    return (
      <div className="mb-1 flex items-center gap-2">
        <span className={`material-symbols-outlined text-[20px] ${light ? 'text-white/80' : 'text-subtle'}`}>mic</span>
        <audio controls preload="metadata" src={attachment.url} className="h-9 w-[220px] max-w-full" />
        {attachment.durationSeconds > 0 && <span className={`text-[11.5px] tabular-nums ${light ? 'text-white/80' : 'text-subtle'}`}>{clock(attachment.durationSeconds)}</span>}
      </div>
    );
  }
  return null;
}

const OFFER_STATUS = { open: ['Open', 'badge-success'], booked: ['Booked', 'badge-brand'], withdrawn: ['Withdrawn', 'badge-neutral'], expired: ['Expired', 'badge-neutral'] };

/** The special offer a business made in chat, with Book and pay for the customer. */
export function OfferCard({ offer, role, companyId, onChanged }) {
  const navigate = useNavigate();
  const { toast, confirm } = useFeedback();
  const [busy, setBusy] = useState(false);
  if (!offer?._id) return null;
  const [label, tone] = OFFER_STATUS[offer.status] || OFFER_STATUS.open;
  const withdraw = async () => {
    if (!(await confirm({ title: 'Withdraw this offer?', message: 'The customer can no longer book it.', confirmLabel: 'Withdraw', tone: 'danger' }))) return;
    setBusy(true);
    try { await api.post(`/company/offers/${offer._id}/withdraw`, {}); toast.success('Offer withdrawn.'); onChanged?.(); }
    catch (error) { toast.error(error.message); }
    finally { setBusy(false); }
  };
  return (
    <div className="mt-2 rounded-xl border border-line bg-surface p-3 text-ink">
      <div className="flex items-start justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-brand-fg"><span className="material-symbols-outlined text-[16px]">local_offer</span>Special offer</p>
        <span className={`badge ${tone}`}>{label}</span>
      </div>
      <p className="mt-1 text-[14.5px] font-semibold">{offer.title}</p>
      {(offer.quantity > 1 || offer.unit) && <p className="text-[12.5px] text-muted">Quantity: {offer.quantity} {offer.unit}</p>}
      {offer.details && <p className="mt-1 whitespace-pre-line text-[13px] text-muted">{offer.details}</p>}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[17px] font-bold tabular-nums">{formatCurrency(offer.price)}</span>
        {offer.status === 'open' && <span className="text-[11.5px] text-subtle">Open until {new Date(offer.expiresAt).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}</span>}
      </div>
      {offer.status === 'open' && role === 'customer' && (
        <button type="button" className="btn btn-primary btn-sm mt-2 w-full" onClick={() => navigate(ROUTES.customizeBooking, { state: { companyId, offerId: offer._id } })}>
          <span className="material-symbols-outlined">shopping_cart_checkout</span>Book and pay this price
        </button>
      )}
      {offer.status === 'open' && role === 'company' && (
        <button type="button" className="btn btn-ghost btn-sm mt-2 w-full" disabled={busy} onClick={withdraw}>{busy ? <Spinner /> : <span className="material-symbols-outlined">undo</span>}Withdraw offer</button>
      )}
    </div>
  );
}

const EMPTY_OFFER = { serviceId: '', title: '', details: '', quantity: '1', unit: '', price: '', validDays: '7' };

/** Business: write a special option and price for this customer. */
export function OfferModal({ open, onClose, conversationId, customerName, onSent }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState(EMPTY_OFFER);
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const { data } = useLiveQuery(open ? '/services' : null);
  const services = data?.services || [];
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

  const check = () => {
    const next = {};
    const title = form.title.trim();
    if (title.length < 3 || title.length > 120) next.title = 'Give the offer a name of 3 to 120 characters';
    if (form.details.length > 1000) next.details = 'Keep the details under 1000 characters';
    if (!/^\d+(\.\d{1,2})?$/.test(form.price.trim()) || Number(form.price) < 1 || Number(form.price) > 10_000_000) next.price = 'Enter a price from 1 to 10,000,000 (at most 2 decimals)';
    if (!/^\d+$/.test(form.quantity.trim()) || Number(form.quantity) < 1 || Number(form.quantity) > 999) next.quantity = 'A whole number from 1 to 999';
    if (form.unit.trim().length > 40) next.unit = 'Under 40 characters';
    if (!/^\d+$/.test(form.validDays.trim()) || Number(form.validDays) < 1 || Number(form.validDays) > 30) next.validDays = '1 to 30 days';
    setErrors(next);
    return !Object.keys(next).length;
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!check()) return;
    setSending(true);
    try {
      const { message } = await api.post('/company/offers', { conversationId, serviceId: form.serviceId || undefined, title: form.title.trim(), details: form.details.trim(), quantity: Number(form.quantity), unit: form.unit.trim(), price: form.price.trim(), validDays: Number(form.validDays) });
      toast.success(`Offer sent to ${customerName}. They can book and pay it from the chat.`);
      setForm(EMPTY_OFFER);
      onSent?.(message);
      onClose();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setSending(false);
    }
  };

  const pickService = (event) => {
    const chosen = services.find((service) => service._id === event.target.value);
    setForm((current) => ({ ...current, serviceId: event.target.value, title: current.title || chosen?.name || '', unit: current.unit || chosen?.unit || '' }));
  };

  const field = (key) => errors[key] && <span className="mt-1 text-[12px] text-danger-fg">{errors[key]}</span>;
  return (
    <Modal open={open} onClose={onClose} title="Make a special offer" description={`A custom option and price just for ${customerName}. They book it from the chat and pay exactly this amount by Raast.`}
      footer={<>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="submit" form="offer-form" className="btn btn-primary" disabled={sending}>{sending ? <Spinner /> : <span className="material-symbols-outlined">send</span>}Send offer</button>
      </>}>
      <form id="offer-form" onSubmit={submit} className="grid gap-3" noValidate>
        {services.length > 0 && (
          <label className="field">
            <span className="label">Based on (optional)</span>
            <select className="input" value={form.serviceId} onChange={pickService}>
              <option value="">Not linked to a listed service</option>
              {services.filter((service) => service.status !== 'Inactive').map((service) => <option key={service._id} value={service._id}>{service.name} · {formatCurrency(service.price)}{service.unit ? ` ${service.unit}` : ''}</option>)}
            </select>
          </label>
        )}
        <label className="field"><span className="label">What you are offering</span><input className="input" value={form.title} maxLength={120} onChange={set('title')} placeholder="e.g. Road marking, 1 metre only" />{field('title')}</label>
        <label className="field"><span className="label">Details</span><textarea className="textarea" rows={3} value={form.details} maxLength={1000} onChange={set('details')} placeholder="Sizes, materials, what is included, timing" />{field('details')}</label>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="field"><span className="label">Quantity</span><input className="input" inputMode="numeric" value={form.quantity} onChange={(event) => setForm((current) => ({ ...current, quantity: event.target.value.replace(/\D/g, '').slice(0, 3) }))} />{field('quantity')}</label>
          <label className="field"><span className="label">Unit</span><input className="input" value={form.unit} maxLength={40} onChange={set('unit')} placeholder="metre, hour, piece" />{field('unit')}</label>
          <label className="field"><span className="label">Total price (PKR)</span><input className="input" inputMode="decimal" value={form.price} onChange={(event) => setForm((current) => ({ ...current, price: event.target.value.replace(/[^\d.]/g, '').slice(0, 11) }))} placeholder="2500" />{field('price')}</label>
        </div>
        <label className="field sm:max-w-[200px]"><span className="label">Open for (days)</span><input className="input" inputMode="numeric" value={form.validDays} onChange={(event) => setForm((current) => ({ ...current, validDays: event.target.value.replace(/\D/g, '').slice(0, 2) }))} />{field('validDays')}</label>
      </form>
    </Modal>
  );
}
