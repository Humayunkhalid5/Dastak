import { useLiveQuery } from '../../../hooks/useLiveQuery';
import { EmptyState, Skeleton } from '../../../components/ui';
import { formatCurrency } from '../../../utils/helpers';

// Phase 6: forecasts and suggestions from the company's own history.
const TREND = { up: ['trending_up', 'text-success-fg'], down: ['trending_down', 'text-danger-fg'], flat: ['trending_flat', 'text-subtle'] };
const THEME_LABEL = { punctuality: 'Punctuality', price: 'Price', quality: 'Work quality', behaviour: 'Behaviour', cleanliness: 'Cleanliness', communication: 'Communication' };

export default function InsightsPanel() {
  const { data, loading } = useLiveQuery('/insights');
  if (loading && !data) return <Skeleton className="h-64 rounded-2xl" />;
  if (!data) return null;
  const date = (value) => new Date(value).toLocaleDateString('en-PK', { weekday: 'short', day: 'numeric', month: 'short' });
  return (
    <>
      <div className="flex items-end justify-between gap-3 pt-2">
        <div><h2 className="text-[17px] font-semibold">Forecast and suggestions</h2><p className="text-[12.5px] text-subtle">Estimates from your recent bookings, stock use and reviews. They get better as you complete more jobs on Dastak.</p></div>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <section className="card">
          <div className="card-header"><h2 className="card-title">Expected bookings, next 7 days</h2></div>
          {data.demand.length ? (
            <ul className="divide-y divide-line">
              {data.demand.map((row) => {
                const [icon, tone] = TREND[row.trend];
                return (
                  <li key={row.service} className="flex items-center gap-3 px-5 py-3 text-[13.5px] sm:px-6">
                    <span className="min-w-0 flex-1 truncate font-medium">{row.service}</span>
                    <span className="text-[12px] text-subtle">last week {row.lastWeek}</span>
                    <span className={`material-symbols-outlined text-[18px] ${tone}`}>{icon}</span>
                    <span className="w-10 text-right font-semibold tabular-nums">{Math.round(row.expectedNext7Days)}</span>
                  </li>
                );
              })}
            </ul>
          ) : <EmptyState icon="query_stats" title="Not enough bookings yet">The forecast starts after a week or two of bookings.</EmptyState>}
        </section>

        <section className="card">
          <div className="card-header"><div><h2 className="card-title">Your prices vs similar businesses</h2><p className="text-[12.5px] text-subtle">Advice only: compared with other businesses in the same category. Nothing changes unless you edit a service.</p></div></div>
          {(data.pricing || []).some((row) => row.position !== 'unknown') ? (
            <ul className="divide-y divide-line">
              {data.pricing.filter((row) => row.position !== 'unknown').slice(0, 8).map((row) => (
                <li key={row.service} className="px-5 py-3 text-[13.5px] sm:px-6">
                  <div className="flex items-baseline justify-between gap-3"><span className="font-medium">{row.service}</span><span className={`text-[12px] font-semibold ${row.position === 'above' ? 'text-warning-fg' : row.position === 'below' ? 'text-brand-fg' : 'text-subtle'}`}>{formatCurrency(row.price)}</span></div>
                  <p className="text-[12px] text-subtle">{row.hint}</p>
                </li>
              ))}
            </ul>
          ) : <EmptyState icon="sell" title="Not enough similar prices yet">Hints appear once at least three other businesses list the same kind of service.</EmptyState>}
        </section>

        <section className="card">
          <div className="card-header"><h2 className="card-title">Reorder soon</h2></div>
          {data.reorder.length ? (
            <ul className="divide-y divide-line">
              {data.reorder.map((row) => (
                <li key={row.sku || row.name} className="px-5 py-3 text-[13.5px] sm:px-6">
                  <div className="flex items-baseline justify-between gap-3"><span className="font-medium">{row.reorderQuantity} × {row.name}</span><span className="text-[12px] text-subtle">by {date(row.orderBy)}</span></div>
                  <p className="text-[12px] text-subtle">{row.reason}{row.estimatedCostPKR ? ` About ${formatCurrency(row.estimatedCostPKR)}.` : ''}</p>
                </li>
              ))}
            </ul>
          ) : <EmptyState icon="inventory_2" title="Stock looks fine" />}
        </section>

        <section className="card">
          <div className="card-header"><h2 className="card-title">Bookings that may cancel</h2></div>
          {data.atRisk.length ? (
            <ul className="divide-y divide-line">
              {data.atRisk.map((row) => (
                <li key={row.bookingId} className="px-5 py-3 text-[13.5px] sm:px-6">
                  <div className="flex items-baseline justify-between gap-3"><span className="font-medium">{row.customer} · {row.service}</span><span className={`text-[12px] font-semibold ${row.level === 'high' ? 'text-danger-fg' : 'text-warning-fg'}`}>{row.level} risk</span></div>
                  <p className="text-[12px] text-subtle"><span className="font-mono">{row.reference}</span> · {date(row.scheduledAt)} · {row.reasons.join(', ') || 'several small signals'}. A reminder call the day before helps.</p>
                </li>
              ))}
            </ul>
          ) : <EmptyState icon="event_available" title="No risky bookings this week" />}
        </section>

        <section className="card">
          <div className="card-header"><h2 className="card-title">What reviews talk about</h2></div>
          {data.themes.length ? (
            <ul className="grid gap-3 p-5 sm:p-6">
              {data.themes.map((row) => (
                <li key={row.theme} className="text-[13.5px]">
                  <div className="flex items-baseline justify-between gap-3"><span className="font-medium">{THEME_LABEL[row.theme] || row.theme}</span><span className="text-[12px] text-subtle">{row.mentions} mentions</span></div>
                  <div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-sunken">
                    <span className="block h-full bg-success" style={{ width: `${(row.positive / row.mentions) * 100}%` }} />
                    <span className="block h-full bg-danger" style={{ width: `${(row.negative / row.mentions) * 100}%` }} />
                  </div>
                  <p className="mt-1 text-[11.5px] text-subtle">{row.positive} good · {row.negative} bad</p>
                </li>
              ))}
            </ul>
          ) : <EmptyState icon="reviews" title="No review themes yet" />}
        </section>
      </div>
    </>
  );
}
