import { Suspense, lazy, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ROUTES } from '../../../constants';
import Reveal from '../../../components/ui/Reveal';

// The 3D city is decoration: if its chunk fails to load, the page still renders.
const HeroScene = lazy(() => import('../../../components/public/HeroScene').catch(() => ({ default: () => null })));

// The 3D city is decoration and its chunk pulls in Three.js, so it is fetched
// only after the hero text has painted. The first screen arrives faster on a
// phone; the scene then fades in on its own.
function DeferredScene({ shift }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(() => setReady(true), { timeout: 1200 });
      return () => window.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(() => setReady(true), 200);
    return () => window.clearTimeout(id);
  }, []);
  if (!ready) return null;
  return <Suspense fallback={null}><HeroScene shift={shift} /></Suspense>;
}

const industries = [
  ['home_repair_service', 'Home services & repair', 'Plumbing · Electrical · AC · Cleaning', 'field-services'],
  ['sports_esports', 'Gaming & electronics', 'Consoles · Games · Phones · Repairs', 'electronics-gaming'],
  ['storefront', 'Local shops & retail', 'Groceries · General store · Home goods', 'retail-products'],
  ['restaurant', 'Restaurants & food', 'Delivery · Pickup · Table reservations', 'food-hospitality'],
  ['spa', 'Salons, spas & wellness', 'Haircut · Facial · Bridal makeup', 'health-beauty'],
  ['local_pharmacy', 'Clinics & pharmacies', 'Doctor visits · Lab tests · Medicines', 'healthcare'],
  ['car_repair', 'Auto repair & car care', 'Car service · Car wash · Roadside help', 'auto-services'],
  ['school', 'Tutoring & training', 'Home tuition · Online classes · Test prep', 'education'],
  ['local_shipping', 'Courier & moving', 'Parcels · House shifting · Freight', 'logistics'],
  ['celebration', 'Events & photography', 'Weddings · Decor · Sound & lights', 'events'],
  ['local_gas_station', 'Fuel & energy', 'LPG refills · Solar · Generators', 'oil-energy'],
  ['devices', 'Digital & IT services', 'Websites · IT support · CCTV', 'digital-technology'],
];

const customerSide = [
  ['travel_explore', 'Find approved companies', 'Search providers by city, area and service.'],
  ['tune', 'Book with a clear price', 'Pick a service, add materials and see the estimate before confirming.'],
  ['my_location', 'Follow the job live', 'Assigned staff, ETA and status on a map.'],
  ['reviews', 'Pay and review', 'Receipts, invoices and ratings linked to every booking.'],
];

const companySide = [
  ['inbox', 'One request inbox', 'Every new booking lands in one list, ready to assign.'],
  ['psychology', 'Smart Dispatch', 'Staff suggestions ranked by distance, workload and rating.'],
  ['inventory_2', 'Staff, stock and services', 'Manage your people, parts and price list in one place.'],
  ['monitoring', 'Revenue and analytics', 'Recorded payments, monthly trends and an assistant for daily questions.'],
];

const lifecycle = [
  ['schedule', 'Pending', 'The customer confirms a booking with a priced service.'],
  ['assignment_ind', 'Assigned', 'The company picks an available staff member.'],
  ['local_shipping', 'En Route', 'Staff head out and the customer sees the ETA.'],
  ['where_to_vote', 'Arrived', 'Arrival is added to the job timeline.'],
  ['construction', 'In Progress', 'Work starts; chat stays open on both sides.'],
  ['task_alt', 'Completed', 'The company closes the work order.'],
  ['payments', 'Paid', 'Payment is recorded and an invoice is issued.'],
  ['star', 'Reviewed', 'The customer rates the job on the company profile.'],
];

const trust = [
  ['verified_user', 'Admin-verified companies'],
  ['qr_code_2', 'Raast QR payments'],
  ['my_location', 'Live job tracking'],
];

const TILE_TONES = ['tile-blue', 'tile-navy', 'tile-sky', 'tile-ice'];

const faqs = [
  ['How does a customer send a request?', 'Choose an approved company, select its service or product, add requirements and confirm. The booking reaches the company workspace straight away.'],
  ['Are companies checked?', 'Companies are listed only after an admin reviews their documents and approves them. Access can be suspended at any time.'],
  ['Which payment methods are supported?', 'Companies record cash and invoice payments after the work is complete; card checkout can be enabled once a payment provider is configured.'],
  ['Can each company use its own terminology?', 'Yes. The business category chosen at registration sets the workspace modules and labels — a retailer sees Orders and Store staff, a field-service company sees Requests and Technicians.'],
  ['Can a booking be cancelled?', 'Customers can cancel Pending or Assigned jobs. Companies can cancel with a recorded reason, which both sides can see.'],
];

function Home() {
  const [openFaq, setOpenFaq] = useState(0);
  const marquee = [...industries, ...industries];

  return (
    <div className="relative">
      {/* Hero */}
      <section className="home-hero relative isolate">
        <div className="home-hero__bg" aria-hidden="true" />
        <div className="mx-auto grid max-w-[1200px] items-center gap-10 px-4 pb-10 pt-10 sm:px-6 md:pt-16 lg:grid-cols-[1fr_1.05fr] lg:gap-6 lg:pb-8">
          {/* min-w-0: the industry rail below is nowrap on phones, and without
              this the grid column would grow to the rail's full width and clip
              the hero instead of letting the rail scroll. */}
          <div className="animate-rise-in min-w-0">
            <Link to={ROUTES.companies} className="hero-eyebrow">
              <span className="hero-eyebrow__tag">New</span>
              <span>Pay by Raast QR on every booking</span>
              <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
            </Link>
            <h1 className="display mt-6 max-w-[640px] text-[44px] font-bold leading-[0.98] text-ink sm:text-[60px] lg:text-[68px]">
              <span className="sm:whitespace-nowrap">Every service job,</span>{' '}<span className="serif-accent hero-accent">from request to receipt.</span>
            </h1>
            <p className="mt-6 max-w-[50ch] text-[17px] leading-7 text-muted">
              Find a trusted company near you, book what you need and follow the job until it is done. Companies get one workspace for requests, staff, stock and payments.
            </p>
            <div className="mt-8 flex flex-wrap gap-3 max-sm:flex-col">
              <Link to={ROUTES.companies} className="btn btn-primary btn-lg group">
                <span className="material-symbols-outlined">search</span>
                Find a company
                <span className="material-symbols-outlined transition-transform duration-300 group-hover:translate-x-0.5">arrow_forward</span>
              </Link>
              <Link to="/company/register" className="btn btn-secondary btn-lg">Register your company</Link>
            </div>
            <ul className="mt-9 flex flex-wrap gap-x-6 gap-y-3">
              {trust.map(([icon, label]) => (
                <li key={label} className="flex items-center gap-2 text-[13.5px] font-medium text-muted">
                  <span className="material-symbols-outlined icon-fill text-[18px] text-brand-fg">{icon}</span>{label}
                </li>
              ))}
            </ul>
          </div>
          <div className="hero-visual min-w-0">
            <div className="hero-stage" aria-hidden="true" />
            <div className="hero-visual__scene">
              <DeferredScene shift={0.13} />
              <span className="scene-hint"><span className="material-symbols-outlined">swipe</span>Drag to turn the city</span>
            </div>
          </div>
        </div>

        {/* Industry ribbon */}
        <div className="mx-auto max-w-[1200px] px-4 pb-14 sm:px-6">
          <p className="text-center text-[12px] font-semibold uppercase tracking-[0.14em] text-subtle">Popular on Dastak</p>
          <div className="marquee mt-4">
            <div className="marquee__track">
              {marquee.map(([icon, name, , value], index) => (
                <Link key={`${value}-${index}`} to={`${ROUTES.companies}?industry=${value}`} className="chip chip-lift" aria-hidden={index >= industries.length ? 'true' : undefined} tabIndex={index >= industries.length ? -1 : undefined}>
                  <span className="material-symbols-outlined">{icon}</span>{name}
                </Link>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Two portals, as a bento */}
      <section className="mx-auto max-w-[1200px] px-4 py-16 sm:px-6 md:py-24">
        <Reveal className="mx-auto max-w-2xl text-center">
          <p className="eyebrow justify-center">Two sides, one platform</p>
          <h2 className="mt-3 text-[34px] font-bold leading-[1.05] sm:text-[44px]">Built for the people who book <span className="serif-accent text-brand-fg">and</span> the people who show up.</h2>
        </Reveal>
        <div className="mt-14 grid gap-5 lg:grid-cols-2">
          <Reveal className="bento bento--light">
            <div className="p-6 md:p-8">
              <p className="eyebrow">For customers</p>
              <h3 className="display mt-3 text-[26px] font-bold leading-tight">Book a trusted company in minutes.</h3>
            </div>
            <div className="bento__mock" aria-hidden="true">
              {[['LH', 'Lahore Home Solutions', 'AC · Plumbing · Electrical', '4.9'], ['CK', 'CoolKing Services', 'AC repair · Installation', '4.8'], ['GS', 'GreenSpark Electric', 'Wiring · Solar · UPS', '4.7']].map(([initials, name, tags, rating], index) => (
                <div key={name} className="mock-row" style={{ '--i': index }}>
                  <span className={`mock-avatar ${TILE_TONES[index]}`}>{initials}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 truncate text-[13.5px] font-semibold text-ink">{name}<span className="material-symbols-outlined icon-fill text-[15px] text-brand-fg">verified</span></span>
                    <span className="block truncate text-[12px] text-subtle">{tags}</span>
                  </span>
                  <span className="flex items-center gap-1 text-[12.5px] font-semibold text-ink"><span className="material-symbols-outlined icon-fill text-[15px] text-warning">star</span>{rating}</span>
                </div>
              ))}
            </div>
            <ul className="grid gap-x-6 gap-y-5 p-6 sm:grid-cols-2 md:p-8">
              {customerSide.map(([icon, heading, text]) => (
                <li key={heading} className="flex gap-3">
                  <span className="icon-tile"><span className="material-symbols-outlined">{icon}</span></span>
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">{heading}</p>
                    <p className="mt-0.5 text-[13.5px] leading-5 text-muted">{text}</p>
                  </div>
                </li>
              ))}
            </ul>
            <div className="px-6 pb-7 md:px-8">
              <Link to={ROUTES.register} className="link inline-flex items-center gap-1">Create a customer account<span className="material-symbols-outlined text-[18px]">arrow_forward</span></Link>
            </div>
          </Reveal>

          <Reveal delay={120} className="bento bento--dark grain">
            <div className="relative p-6 md:p-8">
              <p className="eyebrow !text-[#A0E0EF]">For companies</p>
              <h3 className="display mt-3 text-[26px] font-bold leading-tight text-white">Run operations without spreadsheets.</h3>
            </div>
            <div className="bento__mock bento__mock--dark" aria-hidden="true">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <p className="text-[12px] text-white/60">Revenue this month</p>
                  <p className="display mt-1 text-[28px] font-semibold text-white">PKR 64,735</p>
                </div>
                <span className="rounded-full bg-[#2DD4BF]/15 px-2.5 py-1 text-[12px] font-semibold text-[#6EE7D6]">+18%</span>
              </div>
              <div className="mock-bars">
                {[38, 52, 44, 68, 57, 80, 72, 94].map((height, index) => <i key={index} style={{ '--h': `${height}%`, '--i': index }} />)}
              </div>
            </div>
            <ul className="relative grid gap-x-6 gap-y-5 p-6 sm:grid-cols-2 md:p-8">
              {companySide.map(([icon, heading, text]) => (
                <li key={heading} className="flex gap-3">
                  <span className="icon-tile icon-tile--dark"><span className="material-symbols-outlined">{icon}</span></span>
                  <div className="min-w-0">
                    <p className="font-semibold text-white">{heading}</p>
                    <p className="mt-0.5 text-[13.5px] leading-5 text-white/65">{text}</p>
                  </div>
                </li>
              ))}
            </ul>
            <div className="relative px-6 pb-7 md:px-8">
              <Link to="/company/register" className="inline-flex items-center gap-1 font-semibold text-[#A0E0EF] underline-offset-4 hover:underline">Register your company<span className="material-symbols-outlined text-[18px]">arrow_forward</span></Link>
            </div>
          </Reveal>
        </div>
      </section>

      {/* Lifecycle */}
      <section id="how-it-works" className="scroll-mt-20 px-4 sm:px-6">
        <div className="journey grain mx-auto max-w-[1200px] overflow-hidden rounded-[32px] px-6 py-16 sm:px-10 md:py-20">
          <Reveal className="relative max-w-2xl">
            <p className="eyebrow !text-[#A0E0EF]">How it works</p>
            <h2 className="mt-3 text-[34px] font-bold leading-[1.05] text-white sm:text-[44px]">How a job moves through Dastak</h2>
            <p className="mt-4 text-[16px] text-white/70">Eight steps, from the first request to the final review.</p>
          </Reveal>
          <ol className="journey__steps relative mt-14 grid gap-x-5 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
            {lifecycle.map(([icon, status, text], index) => (
              <Reveal as="li" key={status} delay={(index % 4) * 90} className="journey__step">
                <div className="flex items-center gap-3">
                  <span className="journey__node"><span className="material-symbols-outlined">{icon}</span></span>
                  <span className="font-mono text-[12px] text-white/45">{String(index + 1).padStart(2, '0')}</span>
                </div>
                <p className="mt-5 text-[16px] font-semibold text-white">{status}</p>
                <p className="mt-1.5 text-[13.5px] leading-5 text-white/65">{text}</p>
              </Reveal>
            ))}
          </ol>
        </div>
      </section>

      {/* Industries */}
      <section className="mx-auto max-w-[1200px] px-4 py-20 sm:px-6 md:py-28">
        <div className="grid gap-10 lg:grid-cols-[.8fr_1.2fr] lg:items-start">
          <Reveal className="lg:sticky lg:top-24">
            <p className="eyebrow">Every kind of business</p>
            <h2 className="mt-3 text-[34px] font-bold leading-[1.05] sm:text-[40px]">One platform for every kind of business</h2>
            <p className="mt-4 text-[16px] text-muted">Shops, service providers, restaurants, clinics and more. Each business picks its type and gets the right workspace: products or services, delivery, pickup, home visits, appointments or online work.</p>
            <Link to={ROUTES.companies} className="btn btn-dark btn-lg mt-8">Browse companies<span className="material-symbols-outlined">arrow_forward</span></Link>
          </Reveal>
          <ul className="grid gap-3 sm:grid-cols-2">
            {industries.map(([icon, name, labels, value], index) => (
              <Reveal as="li" key={name} delay={(index % 2) * 80}>
                <Link to={`${ROUTES.companies}?industry=${value}`} className="industry-card group">
                  <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${TILE_TONES[index % 4]}`}><span className="material-symbols-outlined">{icon}</span></span>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-ink">{name}</p>
                    <p className="mt-1 text-[13px] text-muted">{labels}</p>
                  </div>
                  <span className="material-symbols-outlined industry-card__arrow">arrow_forward</span>
                </Link>
              </Reveal>
            ))}
          </ul>
        </div>
      </section>

      {/* CTA band */}
      <section className="px-4 sm:px-6">
        <Reveal className="cta-band grain relative mx-auto max-w-[1200px] overflow-hidden rounded-[32px] px-6 py-16 text-white sm:px-12 md:py-20">
          <div className="cta-band__rings" aria-hidden="true" />
          <div className="relative grid gap-8 md:grid-cols-[1.4fr_1fr] md:items-center">
            <div>
              <h2 className="text-[34px] font-bold leading-[1.05] text-white md:text-[46px]">Bring your company <span className="serif-accent text-[#A0E0EF]">onto Dastak</span></h2>
              <p className="mt-4 max-w-[48ch] text-[16px] text-white/75">Register, upload your business documents and start taking bookings once you are approved.</p>
            </div>
            <div className="flex flex-wrap gap-3 md:justify-end">
              <Link to="/company/register" className="btn btn-lg bg-white text-[#0F1E35] shadow-[0_10px_30px_-10px_rgba(0,0,0,.5)] hover:bg-[#EAF7FC]">Register your company</Link>
              <Link to={ROUTES.contact} className="btn btn-lg border border-white/25 text-white hover:bg-white/10">Talk to sales</Link>
            </div>
          </div>
        </Reveal>
      </section>

      {/* FAQ */}
      <section className="mx-auto grid max-w-[1200px] gap-10 px-4 py-20 sm:px-6 md:py-28 lg:grid-cols-[.8fr_1.2fr]">
        <Reveal>
          <p className="eyebrow">FAQ</p>
          <h2 className="mt-3 text-[34px] font-bold leading-[1.05] sm:text-[40px]">Questions, answered</h2>
          <p className="mt-4 text-[16px] text-muted">Something else? <Link to={ROUTES.contact} className="link">Contact the Dastak team</Link>.</p>
        </Reveal>
        <div className="grid gap-3">
          {faqs.map(([question, answer], index) => (
            <div key={question} className={`faq-item ${openFaq === index ? 'is-open' : ''}`}>
              <button type="button" onClick={() => setOpenFaq(openFaq === index ? -1 : index)} aria-expanded={openFaq === index} className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left text-[15px] font-semibold text-ink">
                {question}
                <span className="faq-item__icon material-symbols-outlined shrink-0">add</span>
              </button>
              <div className={`grid transition-[grid-template-rows] duration-300 ease-out ${openFaq === index ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
                <p className="overflow-hidden px-5 text-[14px] leading-6 text-muted"><span className="block pb-5">{answer}</span></p>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export default Home;
