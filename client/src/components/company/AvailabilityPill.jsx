import { useEffect, useRef, useState } from 'react';
import api from '../../services/api';
import { useLiveQuery, setQueryData } from '../../hooks/useLiveQuery';
import { useFeedback } from '../../hooks/useFeedback';

const OPTIONS = [
  ['auto', 'Automatic', 'Online while someone has Dastak open during business hours'],
  ['online', 'Online', 'Customers see the team as available'],
  ['busy', 'Busy', 'The AI assistant answers for you'],
  ['away', 'Away', 'The AI assistant answers for you'],
];

const DOT = { true: 'bg-success', false: 'bg-warning' };

/** Header pill: is the team available to customers right now? (Phase 1) */
export default function AvailabilityPill() {
  const { data } = useLiveQuery('/ai/status', { events: ['presence:update', '$reconnect'], interval: 60000 });
  const status = data?.status;
  const [open, setOpen] = useState(false);
  const { toast } = useFeedback();
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!status) return null;
  const label = status.manualStatus === 'auto' ? (status.available ? 'Online' : 'Away') : OPTIONS.find(([key]) => key === status.manualStatus)?.[1];

  const choose = async (manualStatus) => {
    setOpen(false);
    try {
      const result = await api.patch('/ai/status', { manualStatus });
      setQueryData('/ai/status', () => result);
    } catch (error) {
      toast.error(error.message);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((value) => !value)} className="btn btn-ghost h-9 gap-1.5 px-2.5 text-[13px]" aria-haspopup="menu" aria-expanded={open} title="Your availability to customers">
        <span className={`h-2 w-2 rounded-full ${DOT[String(Boolean(status.available))]}`} />
        <span className="hidden sm:inline">{label}</span>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-11 z-50 w-72 rounded-2xl border border-line bg-raised p-1.5 shadow-pop">
          {OPTIONS.map(([key, title, hint]) => (
            <button key={key} type="button" role="menuitemradio" aria-checked={status.manualStatus === key} onClick={() => choose(key)} className={`flex w-full items-start gap-2 rounded-xl px-3 py-2 text-left hover:bg-sunken ${status.manualStatus === key ? 'bg-sunken' : ''}`}>
              <span className="material-symbols-outlined mt-0.5 text-[18px] text-brand">{status.manualStatus === key ? 'radio_button_checked' : 'radio_button_unchecked'}</span>
              <span>
                <span className="block text-[13px] font-semibold text-ink">{title}</span>
                <span className="block text-[12px] text-muted">{hint}</span>
              </span>
            </button>
          ))}
          <p className="border-t border-line px-3 pb-1 pt-2 text-[11.5px] text-subtle">
            {status.onlineCount} teammate{status.onlineCount === 1 ? '' : 's'} online{status.openNow ? ' · open now' : status.nextOpening ? ` · opens ${status.nextOpening}` : ''}
          </p>
        </div>
      )}
    </div>
  );
}
