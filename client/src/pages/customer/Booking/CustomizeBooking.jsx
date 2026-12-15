import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ROUTES, companyRoute } from '../../../constants';
import api from '../../../services/api';
import { useAuth } from '../../../hooks/useAuth';
import { useLiveQuery } from '../../../hooks/useLiveQuery';
import { usePageChrome } from '../../../hooks/usePageChrome';
import { useFeedback } from '../../../hooks/useFeedback';
import { Alert, EmptyState, Skeleton, Spinner } from '../../../components/ui';
import { CompanyLogo } from '../../../components/customer/CompanyCard';
import { formatCurrency } from '../../../utils/helpers';
import { readDraft, writeDraft, clearDraft, totalsFor, lineTotal, TIME_SLOTS, slotLabel, localDateInput } from './bookingDraft';
import { fulfillmentOf } from '../../../constants/fulfillment';

function Step({ number, title, hint, children }) {
  return (
    <section className="card card-pad">
      <div className="mb-4 flex items-start gap-3">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-soft text-[13px] font-bold text-brand-fg">{number}</span>
        <div>
          <h2 className="text-[15.5px] font-semibold">{title}</h2>
          {hint && <p className="text-[13px] text-muted">{hint}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function Stepper({ value, onChange, max = 999, label }) {
  return (
    <div className="flex items-center gap-1 rounded-xl border border-line bg-surface p-0.5">
      <button type="button" className="btn btn-ghost btn-icon btn-sm" disabled={value <= 1} onClick={() => onChange(Math.max(1, value - 1))} aria-label={`One less ${label}`}><span className="material-symbols-outlined">remove</span></button>
      <span className="w-8 text-center text-[15px] font-semibold tabular-nums">{value}</span>
      <button type="button" className="btn btn-ghost btn-icon btn-sm" disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))} aria-label={`One more ${label}`}><span className="material-symbols-outlined">add</span></button>
    </div>
  );
}

/** Step 0 when the customer starts from "New booking": every company, searchable, right here. */
// Why "Use my location" did not work, and what to do about it. Shown once, inline.
const LOCATION_HELP = {
  denied: {
    title: 'Location is blocked for this site',
    text: 'Your browser did not ask because location is blocked here (or the pop-up was closed a few times, so it stopped asking).',
    steps: [
      'Click the icon at the left of the address bar (the lock or the settings icon next to the web address).',
      'Find "Location", set it to "Allow" (or click "Reset permission"). If the site is not in the blocked list, the browser blocked it by itself after the pop-up was closed 3 times: use "Reset permissions" there (Edge: edge://settings/content/all, Chrome: chrome://settings/content/all, find this site, Reset/Clear).',
      'Reload the page and press "Use my location" again.',
      'On Windows, also check Settings > Privacy & security > Location: "Location services" and "Let desktop apps access your location" must be on.',
    ],
  },
  unavailable: {
    title: 'Your device could not find your location',
    text: 'Location services may be turned off on this device.',
    steps: [
      'Windows: Settings > Privacy & security > Location, turn on "Location services" and "Let desktop apps access your location".',
      'Phone: turn on Location (GPS) in quick settings.',
      'Then try again, or just type your address.',
    ],
  },
  timeout: { title: 'Finding your location took too long', text: 'Try again near a window or with Wi-Fi on, or type your address.', steps: [] },
  insecure: { title: 'Location needs a secure page', text: 'Browsers only share location on https pages or on localhost. Open the site with https, or type your address.', steps: [] },
  unsupported: { title: 'This browser cannot share location', text: 'Type your address instead.', steps: [] },
};

function LocationHelp({ kind, onRetry, onClose }) {
  const help = LOCATION_HELP[kind] || LOCATION_HELP.unavailable;
  return (
    <div role="alert" className="mt-3 rounded-2xl border border-warning/40 bg-warning-soft/40 p-4 text-[12.5px]">
      <div className="flex items-start gap-2">
        <span className="material-symbols-outlined text-[18px] text-warning-fg">location_off</span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-ink">{help.title}</p>
          <p className="text-muted">{help.text}</p>
          {help.steps.length > 0 && <ol className="mt-2 list-decimal space-y-1 pl-4 text-muted">{help.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
          <div className="mt-3 flex flex-wrap gap-2">
            {kind !== 'insecure' && kind !== 'unsupported' && <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>Try again</button>}
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Type my address instead</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function CompanyPicker({ onPick }) {
  const [search, setSearch] = useState('');
  const { data, loading, error } = useLiveQuery('/companies?limit=200', { events: ['marketplace:updated'] });
  const companies = (data?.companies || []).filter((company) => !search || `${company.name} ${company.city} ${company.location || ''} ${(company.services || []).map((service) => service.name).join(' ')}`.toLowerCase().includes(search.toLowerCase()));
  return (
    <section className="card card-pad">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15.5px] font-semibold">Choose a company</h2>
          <p className="text-[13px] text-muted">Pick who you want to book. You choose the services next.</p>
        </div>
        <label className="input-icon w-full sm:w-72">
          <span className="material-symbols-outlined">search</span>
          <input className="input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search company, city or service" aria-label="Search companies" />
        </label>
      </div>
      {loading && !data ? <div className="grid gap-3 sm:grid-cols-2">{[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-20 rounded-2xl" />)}</div>
        : error && !data ? <Alert>{error.message}</Alert>
          : companies.length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {companies.map((company) => (
                <button key={company._id} type="button" onClick={() => onPick(company)} className="flex items-center gap-3 rounded-2xl border border-line p-4 text-left transition-colors hover:border-brand hover:bg-brand-soft/30">
                  <CompanyLogo company={company} size={42} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold text-ink">{company.name}</span>
                    <span className="block truncate text-[12.5px] text-muted">{[company.city, company.workspace?.label || company.businessCategoryLabel].filter(Boolean).join(' · ')}</span>
                    {company.services?.length > 0 && <span className="block truncate text-[12px] text-subtle">{company.services.slice(0, 3).map((service) => service.name).join(', ')}{company.services.length > 3 ? '…' : ''}</span>}
                  </span>
                  <span className="material-symbols-outlined text-subtle">chevron_right</span>
                </button>
              ))}
            </div>
          ) : <EmptyState icon="storefront" title="No companies match">Try another name, city or service.</EmptyState>}
    </section>
  );
}

function CustomizeBooking() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { toast } = useFeedback();
  const incoming = location.state || {};
  // "New booking" starts clean with the company list; otherwise pick up where the customer left off.
  const saved = incoming.pick ? null : readDraft();
  const [pickedId, setPickedId] = useState('');
  const companyId = pickedId || incoming.companyId || saved?.companyId || '';
  const resume = saved && (!incoming.companyId || incoming.companyId === saved.companyId) && saved.companyId === companyId ? saved : null;

  // Chosen lines: services by id with a quantity, and special offers by id.
  const [selection, setSelection] = useState(() => resume?.selection || {});
  const [offerIds, setOfferIds] = useState(() => resume?.offerIds || (incoming.offerId ? [incoming.offerId] : []));
  const [wantedName, setWantedName] = useState(() => (resume?.selection ? '' : incoming.service || ''));
  const [fulfillment, setFulfillment] = useState(resume?.fulfillment || '');
  const [quantities, setQuantities] = useState(resume?.quantities || {});
  const [address, setAddress] = useState(resume?.serviceLocation?.address ?? (user?.address || ''));
  const [coords, setCoords] = useState(resume?.serviceLocation?.lat ? { lat: resume.serviceLocation.lat, lng: resume.serviceLocation.lng } : null);
  const [locating, setLocating] = useState(false);
  const [locationHelp, setLocationHelp] = useState(null);
  const [urgent, setUrgent] = useState(Boolean(resume?.urgent));
  const [date, setDate] = useState(() => resume?.date || localDateInput(new Date(Date.now() + 86400000)));
  const [time, setTime] = useState(resume?.time || '11:00');
  const [notes, setNotes] = useState(resume?.problemDetails || incoming.problemDetails || '');
  const [error, setError] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);

  const { data: companyData, loading: companyLoading, error: companyError } = useLiveQuery(companyId ? `/companies/${encodeURIComponent(companyId)}` : null, { events: ['marketplace:updated'], keepPrevious: false });
  const company = companyData?.company;
  const services = useMemo(() => company?.services || [], [company]);
  const { data: offerData } = useLiveQuery(companyId && user?.role === 'customer' ? `/offers?companyId=${encodeURIComponent(companyId)}` : null, { events: ['chat:message', 'offer:updated'] });
  const offers = useMemo(() => offerData?.offers || [], [offerData]);
  const workspace = company?.workspace || {};
  const options = workspace.fulfillment?.length ? workspace.fulfillment : ['onsite'];
  const hasAddress = Boolean(address.trim());
  const usable = options.filter((type) => hasAddress || !fulfillmentOf(type).needsAddress);
  const mode = usable.includes(fulfillment) ? fulfillment : usable[0] || options[0];
  const way = fulfillmentOf(mode);
  const anyNeedsAddress = options.some((type) => fulfillmentOf(type).needsAddress);
  const orderWords = options.some((type) => type === 'delivery' || type === 'pickup') && services.some((entry) => entry.kind === 'product');
  const fee = mode === 'delivery' ? Number(workspace.deliveryFee || 0) : 0;

  // Pre-select the service the customer clicked on ("Book" on a company or service card).
  if (wantedName && services.length) {
    const match = services.find((entry) => entry.name === wantedName);
    setWantedName('');
    if (match && !selection[match._id]) setSelection({ ...selection, [match._id]: 1 });
  }

  const lines = useMemo(() => [
    ...offers.filter((offer) => offerIds.includes(offer._id)).map((offer) => ({ type: 'offer', offerId: offer._id, name: offer.title, details: offer.details, unit: offer.unit, qty: offer.quantity || 1, price: offer.price })),
    ...services.filter((entry) => selection[entry._id]).map((entry) => ({ type: 'service', serviceId: entry._id, name: entry.name, kind: entry.kind || 'service', unit: entry.unit || '', qty: selection[entry._id], price: Number(entry.price || 0) })),
  ].map((line) => ({ ...line, total: lineTotal(line) })), [offers, offerIds, services, selection]);

  // Add-ons come from the stock of the first chosen service's business.
  const firstService = lines.find((line) => line.type === 'service')?.name || '';
  const inventoryKey = companyId && firstService ? `/public/inventory?companyId=${encodeURIComponent(companyId)}&serviceName=${encodeURIComponent(firstService)}` : null;
  const { data: inventoryData, loading: inventoryLoading } = useLiveQuery(inventoryKey, { events: ['marketplace:updated'] });
  const items = useMemo(() => (inventoryData?.inventory || []).map((item) => ({
    id: item._id || item.sku || item.name,
    inventoryId: item._id,
    name: item.name,
    price: Number(item.unitPrice ?? item.price ?? 0),
    stock: Number(item.quantity ?? 0),
  })), [inventoryData]);
  const materials = items.map((item) => ({ ...item, qty: Math.min(quantities[item.id] || 0, item.stock || Infinity) })).filter((item) => item.qty > 0);
  const sum = totalsFor(lines, materials, { fee });
  const today = localDateInput();
  const minTimeToday = date === today ? new Date().toTimeString().slice(0, 5) : '00:00';

  const toggleService = (entry) => setSelection((current) => {
    const next = { ...current };
    if (next[entry._id]) delete next[entry._id]; else next[entry._id] = 1;
    return next;
  });
  const setServiceQty = (entry, value) => setSelection((current) => ({ ...current, [entry._id]: value }));
  const toggleOffer = (offer) => setOfferIds((current) => (current.includes(offer._id) ? current.filter((id) => id !== offer._id) : [...current, offer._id]));
  const setQty = (item, delta) => setQuantities((current) => {
    const next = Math.max(0, (current[item.id] || 0) + delta);
    return { ...current, [item.id]: item.stock > 0 ? Math.min(next, item.stock) : next };
  });

  // "Use my location". Problems are shown once, inline under the field (not a new toast
  // on every click), with steps to fix them.
  const useMyLocation = async () => {
    if (locating) return;
    setLocationHelp(null);
    // Browsers only share location on https pages (and http://localhost).
    if (!window.isSecureContext) { setLocationHelp('insecure'); return; }
    if (!('geolocation' in navigator)) { setLocationHelp('unsupported'); return; }
    // If the site is already blocked, the browser will not ask again: explain how to unblock it.
    try {
      const status = await navigator.permissions?.query({ name: 'geolocation' });
      if (status) {
        status.onchange = () => { if (status.state !== 'denied') setLocationHelp(null); };
        if (status.state === 'denied') { setLocationHelp('denied'); return; }
      }
    } catch { /* Permissions API not available: just ask. */ }
    setLocating(true);
    const ask = (highAccuracy) => navigator.geolocation.getCurrentPosition(onPosition, (geoError) => {
      // GPS can be slow or missing on laptops: try once more with Wi-Fi / network location.
      if (highAccuracy && (geoError.code === 2 || geoError.code === 3)) { ask(false); return; }
      setLocating(false);
      setLocationHelp({ 1: 'denied', 2: 'unavailable', 3: 'timeout' }[geoError.code] || 'unavailable');
    }, { enableHighAccuracy: highAccuracy, timeout: highAccuracy ? 10000 : 15000, maximumAge: 60000 });
    ask(true);
  };

  const onPosition = async ({ coords: position }) => {
    setLocationHelp(null);
    const { latitude, longitude } = position;
    setCoords({ lat: latitude, lng: longitude });
    try {
      const result = await api.get(`/geo/reverse?lat=${latitude.toFixed(6)}&lng=${longitude.toFixed(6)}`);
      setAddress(result.address);
      toast.success('Address filled in from your location. Add your house or flat number if it is missing.');
    } catch (lookupError) {
      setAddress((current) => current.trim() || `Near ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`);
      toast.info(lookupError.message);
    } finally {
      setLocating(false);
    }
  };

  const draft = () => ({
    companyId,
    companyName: company?.name || incoming.companyName,
    selection,
    offerIds,
    lines,
    // Older screens read these; the first line stands for the booking.
    service: lines[0]?.name || '',
    servicePrice: lines[0]?.price || 0,
    serviceKind: lines[0]?.kind || 'service',
    fulfillment: mode,
    deliveryFee: fee,
    businessLocation: [company?.location, company?.city].filter(Boolean).join(', '),
    quantities,
    materials,
    serviceLocation: { address: address.trim(), lat: coords?.lat ?? null, lng: coords?.lng ?? null },
    urgent,
    date,
    time,
    problemDetails: notes.trim(),
  });

  useEffect(() => { if (companyId && company) writeDraft(draft()); });

  const review = () => {
    setError('');
    if (!lines.length) return setError(`Choose at least one ${orderWords ? 'item' : 'service'} to continue.`);
    if (way.needsAddress && !hasAddress) return setError(mode === 'delivery' ? 'Add the delivery address.' : 'Add the address where the work should happen.');
    if (!urgent) {
      const when = new Date(`${date}T${time}:00`);
      if (Number.isNaN(when.getTime()) || when.getTime() < Date.now()) return setError('Pick a date and time in the future, or choose Urgent.');
    }
    const value = draft();
    writeDraft(value);
    return navigate(ROUTES.bookingSummary, { state: value });
  };

  const saveForLater = async () => {
    setSavingDraft(true);
    try { await api.put('/auth/booking-draft', { ...draft(), savedAt: new Date().toISOString() }); toast.success('Saved to your account. You can finish this booking any time.'); }
    catch (saveError) { toast.error(saveError.message); }
    finally { setSavingDraft(false); }
  };

  const changeCompany = () => { clearDraft(); setPickedId(''); navigate(ROUTES.customizeBooking, { replace: true, state: { pick: true } }); };

  usePageChrome({
    title: orderWords ? 'New order' : 'New booking',
    subtitle: company ? `with ${company.name}` : 'Choose a company, then what you need, how and when.',
    // Started from "New booking": going back returns to the company list on this page,
    // not to the separate all-companies page.
    backTo: incoming.fromPicker ? -1 : companyId && company ? companyRoute(company.slug || companyId) : ROUTES.bookings,
  });

  if (!companyId) {
    return <CompanyPicker onPick={(picked) => { clearDraft(); setSelection({}); setOfferIds([]); setPickedId(''); navigate(ROUTES.customizeBooking, { state: { companyId: picked.slug || picked._id, companyName: picked.name, fromPicker: true } }); }} />;
  }
  if (companyLoading) return <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]"><div className="grid gap-4"><Skeleton className="h-48 rounded-2xl" /><Skeleton className="h-40 rounded-2xl" /></div><Skeleton className="h-80 rounded-2xl" /></div>;
  if (companyError || !company) return <div className="card"><EmptyState icon="storefront" title="This company can't take bookings right now" action={<button type="button" className="btn btn-primary" onClick={changeCompany}>Choose another company</button>}>{companyError?.message}</EmptyState></div>;

  const quantityFor = (entry) => entry.kind === 'product' || Boolean(entry.unit);
  let step = 0;
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
      <div className="grid gap-5">
        {offers.length > 0 && (
          <Step number={++step} title="Special offers for you" hint={`Made for you by ${company.name}. The price is fixed and is exactly what you pay.`}>
            <div className="grid gap-3">
              {offers.map((offer) => {
                const active = offerIds.includes(offer._id);
                return (
                  <button key={offer._id} type="button" onClick={() => toggleOffer(offer)} aria-pressed={active} className={`flex items-start gap-3 rounded-2xl border p-4 text-left transition-colors ${active ? 'border-brand bg-brand-soft/50 ring-1 ring-brand' : 'border-line hover:border-line-strong'}`}>
                    <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border-2 ${active ? 'border-brand bg-brand text-white' : 'border-line-strong'}`}>{active && <span className="material-symbols-outlined text-[15px]">check</span>}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-semibold text-ink">{offer.title}{(offer.quantity > 1 || offer.unit) && <span className="font-normal text-muted"> · {offer.quantity} {offer.unit}</span>}</span>
                      {offer.details && <span className="block whitespace-pre-line text-[12.5px] text-muted">{offer.details}</span>}
                      <span className="block text-[11.5px] text-subtle">Open until {new Date(offer.expiresAt).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}</span>
                    </span>
                    <span className="text-[14px] font-semibold tabular-nums">{formatCurrency(offer.price)}</span>
                  </button>
                );
              })}
            </div>
          </Step>
        )}

        <Step number={++step} title={workspace.offeringLabel || 'Services'} hint="Choose one or more. Prices are set by the business.">
          <div className="mb-3 flex items-center gap-3 rounded-2xl bg-sunken/70 px-4 py-2.5">
            <CompanyLogo company={company} size={32} />
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{company.name}<span className="font-normal text-subtle"> · {company.city}</span></span>
            <button type="button" onClick={changeCompany} className="btn btn-ghost btn-sm">Change</button>
          </div>
          {services.length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {services.map((entry) => {
                const active = Boolean(selection[entry._id]);
                return (
                  <div key={entry._id || entry.name} className={`rounded-2xl border transition-colors ${active ? 'border-brand bg-brand-soft/50 ring-1 ring-brand' : 'border-line hover:border-line-strong'}`}>
                    <button type="button" onClick={() => toggleService(entry)} aria-pressed={active} className="flex w-full items-start gap-3 p-4 text-left">
                      <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border-2 ${active ? 'border-brand bg-brand text-white' : 'border-line-strong'}`}>{active && <span className="material-symbols-outlined text-[15px]">check</span>}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] font-semibold text-ink">{entry.name}</span>
                        <span className="block text-[12.5px] text-muted">{[entry.category, entry.kind === 'product' ? 'Product' : entry.durationMinutes ? `${entry.durationMinutes} min` : null].filter(Boolean).join(' · ')}</span>
                      </span>
                      <span className="text-right"><span className="block text-[14px] font-semibold tabular-nums">{entry.price ? formatCurrency(entry.price) : 'Free'}</span>{entry.unit && <span className="block text-[11.5px] text-subtle">{entry.unit}</span>}</span>
                    </button>
                    {active && quantityFor(entry) && (
                      <div className="flex items-center justify-between gap-3 border-t border-line/70 px-4 py-2.5">
                        <span className="text-[13px] text-muted">Quantity{entry.unit ? ` (${entry.unit})` : ''}</span>
                        <Stepper value={selection[entry._id]} onChange={(value) => setServiceQty(entry, value)} label={entry.name} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : <EmptyState icon="inventory" title="Nothing published yet">This business hasn't published anything to book yet. Message them to ask.</EmptyState>}
          <p className="mt-3 text-[12.5px] text-subtle">Need a different size or amount, like only 1 metre? <button type="button" className="link" onClick={() => navigate(`${ROUTES.chat}/${company.slug || company._id}`)}>Ask {company.name} in chat</button> for a special offer at its own price.</p>
        </Step>

        {anyNeedsAddress && (
          <Step number={++step} title="Your location" hint="Where the work or delivery should happen. Leave it empty if you will go to the business.">
            <div className="flex flex-col gap-2 sm:flex-row">
              <label className="input-icon flex-1">
                <span className="material-symbols-outlined">location_on</span>
                <input className="input" value={address} maxLength={300} onChange={(event) => { setAddress(event.target.value); if (!event.target.value.trim()) setCoords(null); }} placeholder="House, street, area, city" aria-label="Your address" />
              </label>
              <button type="button" onClick={useMyLocation} disabled={locating} className="btn btn-secondary h-11">{locating ? <Spinner /> : <span className="material-symbols-outlined">my_location</span>}{locating ? 'Finding you…' : 'Use my location'}</button>
            </div>
            {locationHelp && <LocationHelp kind={locationHelp} onRetry={useMyLocation} onClose={() => setLocationHelp(null)} />}
            {coords && hasAddress && <p className="mt-2 flex items-center gap-1 text-[12.5px] text-success-fg"><span className="material-symbols-outlined text-[16px]">check_circle</span>Exact location attached: staff can navigate straight to you.</p>}
            {!hasAddress && <p className="mt-2 text-[12.5px] text-subtle">Without a location, visits to your address{options.includes('delivery') ? ' and delivery' : ''} are not available.</p>}
          </Step>
        )}

        <Step number={++step} title="How do you want it?" hint={options.length > 1 ? 'Choose what suits you; the business offers these options.' : 'This is how this business serves customers.'}>
          <div className={`grid gap-3 ${options.length > 1 ? 'sm:grid-cols-2 lg:grid-cols-3' : ''}`}>
            {options.map((type) => {
              const info = fulfillmentOf(type);
              const disabled = !usable.includes(type);
              const active = type === mode && !disabled;
              return (
                <button key={type} type="button" disabled={disabled} onClick={() => setFulfillment(type)} aria-pressed={active} className={`flex items-start gap-3 rounded-2xl border p-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${active ? 'border-brand bg-brand-soft/50 ring-1 ring-brand' : 'border-line hover:border-line-strong'}`}>
                  <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${active ? 'bg-brand text-white' : 'bg-sunken text-subtle'}`}><span className="material-symbols-outlined text-[19px]">{info.icon}</span></span>
                  <span className="min-w-0">
                    <span className="block text-[14px] font-semibold text-ink">{info.label}</span>
                    <span className="block text-[12.5px] text-muted">{disabled ? 'Add your location first' : type === 'delivery' ? (Number(workspace.deliveryFee) ? `Delivery fee ${formatCurrency(workspace.deliveryFee)}` : 'Free delivery') : info.addressHint || `At ${company.name}`}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {!usable.length && <p className="mt-3 text-[12.5px] text-danger-fg">This business only works at your address. Add your location above to book.</p>}
          {!way.needsAddress && usable.length > 0 && mode !== 'remote' && <p className="mt-3 text-[12.5px] text-muted">You go to {company.name}{company.location ? `, ${[company.location, company.city].filter(Boolean).join(', ')}` : ''}.</p>}
        </Step>

        <Step number={++step} title="Add-ons" hint="Optional extras from the business's own stock.">
          {!firstService ? <p className="well px-4 py-3 text-[13.5px] text-muted">Choose a service to see its add-ons.</p>
            : inventoryLoading ? <div className="grid gap-3">{[0, 1].map((key) => <Skeleton key={key} className="h-14 rounded-xl" />)}</div> : items.length ? (
              <ul className="divide-y divide-line rounded-2xl border border-line">
                {items.map((item) => {
                  const qty = quantities[item.id] || 0;
                  return (
                    <li key={item.id} className="flex items-center gap-3 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14px] font-medium">{item.name}</p>
                        <p className="text-[12px] text-subtle">{formatCurrency(item.price)} each · {item.stock > 0 ? `${item.stock} in stock` : 'Out of stock'}</p>
                      </div>
                      <div className="flex items-center gap-1 rounded-xl border border-line p-0.5">
                        <button type="button" className="btn btn-ghost btn-icon btn-sm" disabled={!qty} onClick={() => setQty(item, -1)} aria-label={`Remove one ${item.name}`}><span className="material-symbols-outlined">remove</span></button>
                        <span className="w-7 text-center text-[14px] font-semibold tabular-nums">{qty}</span>
                        <button type="button" className="btn btn-ghost btn-icon btn-sm" disabled={item.stock <= 0 || qty >= item.stock} onClick={() => setQty(item, 1)} aria-label={`Add one ${item.name}`}><span className="material-symbols-outlined">add</span></button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="well px-4 py-3 text-[13.5px] text-muted">No add-ons are listed for this.</p>}
        </Step>

        <Step number={++step} title="When" hint={urgent ? 'The business is told this is urgent and sees it first.' : `Pick a day and a preferred ${way.whenLabel.toLowerCase()}, or ask for it as soon as possible.`}>
          <button type="button" onClick={() => setUrgent((value) => !value)} aria-pressed={urgent} className={`mb-4 flex w-full items-start gap-3 rounded-2xl border p-4 text-left transition-colors ${urgent ? 'border-danger bg-danger-soft/50 ring-1 ring-danger' : 'border-line hover:border-line-strong'}`}>
            <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${urgent ? 'bg-danger text-white' : 'bg-sunken text-subtle'}`}><span className="material-symbols-outlined text-[19px]">bolt</span></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold text-ink">Urgent: as soon as possible</span>
              <span className="block text-[12.5px] text-muted">For emergencies, like a burst pipe or no power. Same price, no extra charge: the business is just told to come first.</span>
            </span>
            <span className={`mt-1 grid h-5 w-5 shrink-0 place-items-center rounded-md border-2 ${urgent ? 'border-danger bg-danger text-white' : 'border-line-strong'}`}>{urgent && <span className="material-symbols-outlined text-[15px]">check</span>}</span>
          </button>
          <div className={`mb-4 rounded-2xl border px-4 py-3 text-[12.5px] ${urgent ? 'border-danger/30 bg-danger-soft/30' : 'border-line bg-sunken/50'}`}>
            <p className="mb-1.5 font-semibold text-ink">How urgent works</p>
            <ul className="grid gap-1 text-muted">
              <li className="flex gap-2"><span className="material-symbols-outlined text-[16px] text-subtle">schedule</span><span><b className="font-medium text-ink">Time:</b> booked for right now instead of a date and time you pick. The business gets an urgent alert and sees it at the top of its list.</span></li>
              <li className="flex gap-2"><span className="material-symbols-outlined text-[16px] text-subtle">payments</span><span><b className="font-medium text-ink">Cost:</b> no urgent fee. You pay exactly the prices shown, nothing more.</span></li>
              <li className="flex gap-2"><span className="material-symbols-outlined text-[16px] text-subtle">lightbulb</span><span><b className="font-medium text-ink">Example:</b> {lines.length ? `${lines[0].name}${lines.length > 1 ? ` and ${lines.length - 1} more` : ''} costs ${formatCurrency(sum.total)} either way. Marked urgent, the total stays ${formatCurrency(sum.total)}, and the business is asked to come as soon as it can.` : `a ${formatCurrency(3500)} repair visit costs ${formatCurrency(3500)} either way. Marked urgent, it still costs ${formatCurrency(3500)}, and the business is asked to come as soon as it can.`}</span></li>
              <li className="flex gap-2"><span className="material-symbols-outlined text-[16px] text-subtle">chat</span><span><b className="font-medium text-ink">If they can't come now:</b> they tell you in chat or suggest another time, and you can still cancel.</span></li>
            </ul>
          </div>
          {!urgent && (
            <div className="grid gap-4 sm:grid-cols-[200px_minmax(0,1fr)] sm:items-start">
              <label className="field">
                <span className="label">Date</span>
                <input type="date" className="input" min={today} value={date} onChange={(event) => setDate(event.target.value)} />
              </label>
              <fieldset className="field">
                <legend className="label mb-1.5">{way.whenLabel}</legend>
                <div className="flex flex-wrap gap-2">
                  {TIME_SLOTS.map((slot) => {
                    const disabled = date === today && slot <= minTimeToday;
                    return <button key={slot} type="button" disabled={disabled} aria-pressed={time === slot} onClick={() => setTime(slot)} className="chip disabled:cursor-not-allowed disabled:opacity-40">{slotLabel(slot)}</button>;
                  })}
                </div>
              </fieldset>
            </div>
          )}
        </Step>

        <Step number={step + 1} title="Notes for the business" hint="Anything they should know: sizes, measurements, access instructions.">
          <textarea className="textarea" rows={4} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder={mode === 'onsite' ? 'e.g. The kitchen sink is leaking. Gate code 4512, call on arrival.' : mode === 'delivery' ? 'e.g. Ring the bell twice; leave with the guard if no answer.' : mode === 'remote' ? 'e.g. Share the files in chat; I am free after 6 pm.' : 'e.g. Please keep it ready by 5 pm.'} />
          <p className="mt-1.5 text-right text-[12px] text-subtle">{notes.length}/2000</p>
        </Step>
      </div>

      <aside className="card overflow-hidden lg:sticky lg:top-24">
        <div className="flex items-center gap-3 border-b border-line p-5">
          <CompanyLogo company={company} size={42} />
          <div className="min-w-0">
            <p className="truncate font-semibold">{company.name}</p>
            <p className="truncate text-[12.5px] text-subtle">{company.city}</p>
          </div>
          {urgent && <span className="badge badge-danger ml-auto">Urgent</span>}
        </div>
        <dl className="grid gap-2.5 p-5 text-[13.5px]">
          {lines.length ? lines.map((line) => (
            <div key={line.offerId || line.serviceId} className="flex justify-between gap-3"><dt className="text-muted">{line.type === 'service' && line.qty > 1 ? `${line.qty} × ` : ''}{line.name}{line.type === 'offer' && <span className="badge badge-brand ml-1.5 align-middle">Offer</span>}</dt><dd className="font-medium tabular-nums">{formatCurrency(line.total)}</dd></div>
          )) : <p className="text-[13px] text-subtle">Nothing chosen yet.</p>}
          {materials.map((item) => <div key={item.id} className="flex justify-between gap-3"><dt className="truncate text-muted">{item.name} × {item.qty}</dt><dd className="font-medium tabular-nums">{formatCurrency(item.qty * item.price)}</dd></div>)}
          {sum.tax > 0 && <div className="flex justify-between gap-3"><dt className="text-muted">Tax</dt><dd className="font-medium tabular-nums">{formatCurrency(sum.tax)}</dd></div>}
          {mode === 'delivery' && usable.length > 0 && <div className="flex justify-between gap-3"><dt className="text-muted">Delivery</dt><dd className="font-medium tabular-nums">{sum.fee ? formatCurrency(sum.fee) : 'Free'}</dd></div>}
          <div className="divider my-1" />
          <div className="flex items-baseline justify-between gap-3"><dt className="font-semibold">Total</dt><dd className="text-[20px] font-bold tabular-nums">{formatCurrency(sum.total)}</dd></div>
        </dl>
        <div className="grid gap-2 border-t border-line bg-sunken/40 p-5">
          <Alert>{error}</Alert>
          <button type="button" onClick={review} className="btn btn-primary btn-lg w-full" disabled={!lines.length || !usable.length}>{orderWords ? 'Review order' : 'Review booking'}</button>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => navigate(`${ROUTES.chat}/${company.slug || company._id}`)} className="btn btn-secondary"><span className="material-symbols-outlined">chat</span>Ask first</button>
            <button type="button" onClick={saveForLater} disabled={savingDraft} className="btn btn-secondary">{savingDraft ? <Spinner /> : <span className="material-symbols-outlined">bookmark</span>}Save</button>
          </div>
          <p className="text-center text-[12px] text-subtle">{user?.paymentExempt ? 'Test account: no payment is needed.' : "You won't be charged yet. After you confirm, you pay this exact total by Raast."}</p>
        </div>
      </aside>
    </div>
  );
}

export default CustomizeBooking;
