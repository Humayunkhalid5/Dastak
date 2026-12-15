import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
// The admin app shares the client's dependency runtime (see package.json scripts).
import { io } from '../../client/node_modules/socket.io-client/dist/socket.io.esm.min.js';
import AiConsole from './AiConsole.jsx';
import { PaymentChecks, PaymentLogs } from './RaastPayments.jsx';
import Payouts from './Payouts.jsx';
import { passwordProblem, signupPasswordProblem, normalizeEmail, PASSWORD_MIN } from './credentials.js';
import { applyLanguage, savedLanguage } from './i18n/index.js';
import { DataTable, Empty, Icon, Logo, LogoMark, Modal, Skeleton, Status, ToastProvider, useToast } from './ui.jsx';

/* ------------------------------------------------------------------ setup */
const SECTIONS = [
  ['Platform', [
    ['overview', 'space_dashboard', 'Overview'],
    ['requests', 'approval', 'Registration requests'],
    ['companies', 'domain', 'Companies'],
    ['removal', 'gpp_maybe', 'Access & listing'],
  ]],
  ['Operations', [
    ['bookings', 'work', 'Jobs'],
    ['paychecks', 'fact_check', 'Payment checks'],
    ['paylogs', 'account_balance', 'Payment logs'],
    ['payouts', 'send_money', 'Business payouts'],
    ['payments', 'payments', 'Finance'],
    ['reviews', 'star', 'Ratings & reviews'],
    ['users', 'group', 'Users'],
    ['support', 'support_agent', 'Support'],
  ]],
  ['AI', [
    ['ai', 'smart_toy', 'AI console'],
  ]],
  ['System', [
    ['health', 'monitor_heart', 'System traffic'],
    ['reports', 'lab_profile', 'Reports'],
    ['settings', 'shield_person', 'Security settings'],
  ]],
];
const FLAT = SECTIONS.flatMap(([, items]) => items);
const DESCRIPTIONS = {
  overview: 'Platform activity across every company',
  requests: 'Review documents before a company goes live',
  companies: 'Every registered company and its approval state',
  removal: 'Control portal access and marketplace visibility',
  bookings: 'All jobs across the platform',
  paychecks: 'Read-only: Raast payments waiting at each business, and bank alerts that matched no booking',
  paylogs: 'Payment & Fulfillment Logs: every verified booking payment, permanent',
  payouts: 'What each business is owed, commission, and every payout sent',
  payments: 'Recorded revenue and the payment ledger',
  reviews: 'Published customer feedback',
  users: 'Customer and company accounts',
  support: 'Messages from the public contact form and users',
  health: 'API requests, errors and live connections in the last hour',
  reports: 'Platform KPIs and full data exports',
  settings: 'Your Super Admin sign-in identity',
  ai: 'Assistant usage, plans, safety review and the platform AI switch',
};
const IDS = new Set(FLAT.map(([id]) => id));
const ENDPOINT = { overview: '/overview', health: '/traffic', reports: '/overview', requests: '/requests', companies: '/companies', removal: '/companies', bookings: '/bookings', payments: '/payments', paychecks: '/payment-checks', paylogs: '/payment-ledger', payouts: '/payouts', reviews: '/reviews', users: '/users', support: '/support', ai: '/ai/overview' };
const TOKEN_KEY = 'dastak-admin-token';
const store = (method, key, value) => { try { return method === 'get' ? localStorage.getItem(key) : method === 'set' ? localStorage.setItem(key, value) : localStorage.removeItem(key); } catch { return null; } };

const apiBase = () => (import.meta.env.VITE_ADMIN_API_URL || import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
async function api(path, options = {}) {
  const base = apiBase();
  const url = base ? (base.endsWith('/api') ? `${base}/admin${path}` : `${base}/api/admin${path}`) : `/api/admin${path}`;
  let response;
  try {
    response = await fetch(url, { credentials: 'include', ...options, headers: { 'Content-Type': 'application/json', ...(store('get', TOKEN_KEY) ? { Authorization: `Bearer ${store('get', TOKEN_KEY)}` } : {}), ...(options.headers || {}) } });
  } catch { throw new Error('Cannot reach the Dastak server.'); }
  const data = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(data?.message || `Request failed (${response.status})`); error.status = response.status; throw error; }
  return data;
}

const money = (value) => `PKR ${Number(value || 0).toLocaleString('en-PK')}`;
const date = (value) => (value ? new Intl.DateTimeFormat('en-PK', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—');
const initials = (name) => String(name || '?').split(' ').filter(Boolean).map((part) => part[0]).slice(0, 2).join('').toUpperCase();

function downloadCsv(kind, rows = [], columns) {
  if (!rows.length) return;
  const cols = columns || Object.keys(rows[0]).filter((key) => !['__v', 'businessLicense', 'logo', 'heroImage'].includes(key)).map((key) => [key, (row) => row[key]]);
  const csv = [cols.map(([label]) => label), ...rows.map((row) => cols.map(([, get]) => { const value = get(row); return typeof value === 'object' && value !== null ? JSON.stringify(value) : value; }))]
    .map((row) => row.map((cell) => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `dastak-${kind}-${new Date().toISOString().slice(0, 10)}.csv`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ------------------------------------------------------------------ theme */
function useTheme() {
  const [theme, setThemeState] = useState(() => document.documentElement.getAttribute('data-theme') || 'light');
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0B0F15' : '#F3F8FC');
  }, [theme]);
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.classList.add('theme-transition');
    window.setTimeout(() => document.documentElement.classList.remove('theme-transition'), 400);
    store('set', 'dastak-admin-theme', next);
    setThemeState(next);
  };
  return [theme, toggle];
}

/* ------------------------------------------------------------------ login */
// Same policy as the API (server/src/utils/credentials.js); the list shows the basics, passwordProblem the rest.
const PASSWORD_RULES = [
  [`${PASSWORD_MIN}+ characters`, (value) => value.length >= PASSWORD_MIN],
  ['A letter', (value) => /\p{L}/u.test(value)],
  ['A number or symbol', (value) => /[\p{N}\p{P}\p{S}]/u.test(value)],
  ['Not a common or guessable password', (value) => value.length >= PASSWORD_MIN && !passwordProblem(value)],
];

function PasswordInput({ label, value, onChange, autoComplete, autoFocus }) {
  const [shown, setShown] = useState(false);
  return (
    <label className="field">
      <span className="label">{label}</span>
      <span className="password">
        <input className="input" type={shown ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={autoComplete} autoFocus={autoFocus} required />
        <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => setShown((current) => !current)} aria-label={shown ? 'Hide password' : 'Show password'}><Icon name={shown ? 'visibility_off' : 'visibility'} /></button>
      </span>
    </label>
  );
}

function Login({ onLogin }) {
  const toast = useToast();
  const [mode, setMode] = useState('signin');
  const [form, setForm] = useState({ email: '', password: '', newPassword: '', confirmPassword: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: typeof value === 'string' ? value : value.target.value }));
  const changing = mode === 'change';
  const mismatch = changing && form.confirmPassword && form.confirmPassword !== form.newPassword;

  const switchMode = (next) => { setMode(next); setError(''); setTried(false); setForm((current) => ({ ...current, password: '', newPassword: '', confirmPassword: '' })); };

  const submit = async (event) => {
    event.preventDefault();
    if (changing) {
      setTried(true);
      const missing = PASSWORD_RULES.filter(([, test]) => !test(form.newPassword)).map(([label]) => label.toLowerCase());
      if (missing.length) { setError(passwordProblem(form.newPassword, { email: form.email }) || `The new password needs ${missing.join(', ')}.`); return; }
      if (form.newPassword !== form.confirmPassword) { setError('The new password and confirmation do not match.'); return; }
      if (form.newPassword === form.password) { setError('Choose a password different from the current one.'); return; }
    }
    setBusy(true);
    setError('');
    try {
      const result = changing
        ? await api('/auth/change-password', { method: 'POST', body: JSON.stringify({ email: form.email, currentPassword: form.password, newPassword: form.newPassword }) })
        : await api('/auth/login', { method: 'POST', body: JSON.stringify({ email: form.email, password: form.password }) });
      if (result.token) store('set', TOKEN_KEY, result.token);
      if (changing) toast('Password changed. Other admin sessions were signed out.');
      onLogin(result.user);
    } catch (requestError) { setError(requestError.message); }
    finally { setBusy(false); }
  };

  return (
    <main className="login">
      <aside className="login-brand" aria-hidden="true">
        <div className="login-brand__top">
          <span className="login-brand__mark"><LogoMark size={44} /></span>
          <span className="login-brand__name">Dastak <small>Admin</small></span>
        </div>
        <div className="login-brand__body">
          <h2>Run the whole marketplace from one place.</h2>
          <p>Approve businesses, follow every job and payment, and keep reviews honest.</p>
          <ul className="login-brand__list">
            {[['verified', 'Business approvals', 'Check documents and approve new companies.'], ['receipt_long', 'Jobs and payments', 'See every booking, invoice and payout.'], ['star', 'Reviews and support', 'Keep reviews honest and answer every ticket.']].map(([icon, title, text]) => (
              <li key={title}><span className="login-brand__icon"><Icon name={icon} /></span><span><b>{title}</b><small>{text}</small></span></li>
            ))}
          </ul>
        </div>
        <p className="login-brand__foot"><Icon name="lock" />For authorised Dastak staff only. Every action is logged.</p>
      </aside>
      <section className="login-main">
        <form className="login-form" onSubmit={submit} key={mode}>
          <div className="login-mobile-logo"><Logo /></div>
          <div className="login-form__head">
            <h1>{changing ? 'Change your password' : 'Sign in to the console'}</h1>
            <p>{changing ? 'Confirm your current password, then choose a new one. Other admin sessions are signed out.' : 'Use your Super Admin email and password.'}</p>
          </div>
          <label className="field"><span className="label">Email</span><input className="input" type="email" value={form.email} onChange={set('email')} autoComplete="username" placeholder="you@company.com" required autoFocus /></label>
          <PasswordInput label={changing ? 'Current password' : 'Password'} value={form.password} onChange={set('password')} autoComplete="current-password" />
          {changing && (
            <>
              <PasswordInput label="New password" value={form.newPassword} onChange={set('newPassword')} autoComplete="new-password" />
              <ul className="rules" aria-label="Password rules">
                {PASSWORD_RULES.map(([label, test]) => <li key={label} className={test(form.newPassword) ? 'ok' : tried ? 'missing' : ''}><Icon name={test(form.newPassword) ? 'check_circle' : 'radio_button_unchecked'} />{label}</li>)}
              </ul>
              <PasswordInput label="Confirm new password" value={form.confirmPassword} onChange={set('confirmPassword')} autoComplete="new-password" />
              {mismatch && <p className="hint-error"><Icon name="error" />Passwords do not match</p>}
            </>
          )}
          {error && <p className="alert"><Icon name="error" />{error}</p>}
          <button className="btn btn-primary login-submit" disabled={busy}>{busy ? 'Please wait…' : changing ? 'Change password' : 'Sign in'}{!busy && <Icon name="arrow_forward" />}</button>
          <div className="login-divider" />
          <button type="button" className="btn btn-ghost login-switch" onClick={() => switchMode(changing ? 'signin' : 'change')}>
            <Icon name={changing ? 'arrow_back' : 'key'} />{changing ? 'Back to sign in' : 'Change password'}
          </button>
        </form>
      </section>
    </main>
  );
}

/* --------------------------------------------------------------- sections */
function Metric({ icon, label, value, hint, tone = 'brand', onClick }) {
  return (
    <button type="button" className="card metric" onClick={onClick} style={{ textAlign: 'left', cursor: onClick ? 'pointer' : 'default', border: '1px solid rgb(var(--line))' }}>
      <span className="metric-top">{label}<span className={`metric-icon tone-${tone}`}><Icon name={icon} fill /></span></span>
      <span><b>{value}</b>{hint && <small style={{ display: 'block', marginTop: 4 }}>{hint}</small>}</span>
    </button>
  );
}

const PIPELINE_COLORS = { Pending: '#F5A623', Assigned: '#8B8FF7', 'En Route': '#60C1E5', Arrived: '#2A9BD8', 'In Progress': '#005A9C', Completed: '#14B8A6', Paid: '#0F766E', Reviewed: '#1F365D', Cancelled: '#E5484D' };

/** Smooth SVG path through points (Catmull-Rom to Bezier). */
function smoothPath(points) {
  if (points.length < 2) return '';
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x0, y0] = points[i - 1] || points[i];
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    const [x3, y3] = points[i + 2] || points[i + 1];
    d += ` C${x1 + (x2 - x0) / 6},${y1 + (y2 - y0) / 6} ${x2 - (x3 - x1) / 6},${y2 - (y3 - y1) / 6} ${x2},${y2}`;
  }
  return d;
}

function Sparkline({ values }) {
  const id = useId();
  if (values.length < 2) return null;
  const max = Math.max(...values); const min = Math.min(...values);
  const points = values.map((value, index) => [(index / (values.length - 1)) * 100, 28 - ((value - min) / Math.max(1, max - min)) * 24]);
  const line = smoothPath(points);
  return (
    <svg className="spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id={`spark-${id}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="currentColor" stopOpacity=".22" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs>
      <path d={`${line} L100,32 L0,32 Z`} fill={`url(#spark-${id})`} />
      <path d={line} fill="none" stroke="currentColor" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Revenue chart: this period as a filled line, the period before as a dashed line, and a value pill. */
function AreaChart({ rows, previous = [] }) {
  const [active, setActive] = useState(rows.length - 1);
  const width = 640; const height = 250; const pad = { top: 46, right: 14, bottom: 28, left: 52 };
  const max = Math.max(1, ...rows.map((row) => row.value), ...previous.map((row) => row.value)) * 1.1;
  const x = (index) => pad.left + (index / Math.max(1, rows.length - 1)) * (width - pad.left - pad.right);
  const y = (value) => pad.top + (1 - value / max) * (height - pad.top - pad.bottom);
  const line = smoothPath(rows.map((row, index) => [x(index), y(row.value)]));
  const before = previous.length === rows.length ? smoothPath(previous.map((row, index) => [x(index), y(row.value)])) : '';
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((step) => step * max);
  const short = (value) => (value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(Math.round(value)));
  const current = rows[active];
  return (
    <div className="area-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Revenue by month" onMouseLeave={() => setActive(rows.length - 1)}>
        <defs><linearGradient id="area-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="rgb(var(--brand))" stopOpacity=".2" /><stop offset="1" stopColor="rgb(var(--brand))" stopOpacity="0" /></linearGradient></defs>
        {ticks.map((tick) => <g key={tick}><line x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} className="area-chart__grid" /><text x={pad.left - 10} y={y(tick) + 4} textAnchor="end" className="area-chart__axis">{short(tick)}</text></g>)}
        {before && <path d={before} fill="none" className="area-chart__prev" />}
        {rows.length > 1 && <path d={`${line} L${x(rows.length - 1)},${height - pad.bottom} L${pad.left},${height - pad.bottom} Z`} fill="url(#area-fill)" />}
        {rows.length > 1 && <path d={line} fill="none" className="area-chart__line" />}
        {current && <line x1={x(active)} x2={x(active)} y1={y(current.value)} y2={height - pad.bottom} className="area-chart__cursor" />}
        {rows.map((row, index) => (
          <g key={row.label}>
            <text x={x(index)} y={height - 8} textAnchor="middle" className="area-chart__axis">{row.label}</text>
            {index === active && <circle cx={x(index)} cy={y(row.value)} r={5} className="area-chart__dot is-active" />}
            <rect x={x(index) - (width / rows.length) / 2} y={0} width={width / rows.length} height={height} fill="transparent" onMouseEnter={() => setActive(index)} />
          </g>
        ))}
      </svg>
      {current && (
        <div className="area-chart__tip" style={{ left: `${Math.min(90, Math.max(10, (x(active) / width) * 100))}%`, top: `${(y(current.value) / height) * 100}%` }}>
          <b>{money(current.value)}</b>
          {previous[active] && <span>{previous[active].label}: {money(previous[active].value)}</span>}
        </div>
      )}
    </div>
  );
}

const DONUT_GROUPS = [
  ['Waiting', ['Pending'], '#F5A623'],
  ['In progress', ['Assigned', 'En Route', 'Arrived', 'In Progress'], 'rgb(var(--brand))'],
  ['Completed', ['Completed', 'Paid', 'Reviewed'], '#14B8A6'],
  ['Cancelled', ['Cancelled'], '#E5484D'],
];

function Donut({ groups, total }) {
  const radius = 54; const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <svg className="donut" viewBox="0 0 150 150" role="img" aria-label="Jobs by status">
      <circle cx="75" cy="75" r={radius} className="donut__track" />
      {groups.filter((group) => group.count > 0).map((group) => {
        const length = (group.count / total) * circumference;
        const arc = <circle key={group.name} cx="75" cy="75" r={radius} fill="none" stroke={group.color} strokeWidth="16" strokeDasharray={`${Math.max(0.5, length - (groups.length > 1 ? 2 : 0))} ${circumference}`} strokeDashoffset={-offset} transform="rotate(-90 75 75)" />;
        offset += length;
        return arc;
      })}
      <text x="75" y="72" textAnchor="middle" className="donut__value">{total.toLocaleString('en-PK')}</text>
      <text x="75" y="92" textAnchor="middle" className="donut__label">jobs</text>
    </svg>
  );
}

/** Change from last month in %, or null when there is nothing to compare. */
const monthDelta = (values) => {
  const [previous, latest] = values.slice(-2);
  if (latest === undefined || previous === undefined) return null;
  if (!previous) return latest ? 'new' : 0;
  return Math.round(((latest - previous) / previous) * 100);
};

function Kpi({ icon, label, value, delta, tone = 'blue', series = [], onClick }) {
  return (
    <button type="button" className={`card kpi kpi--${tone}`} onClick={onClick}>
      <span className="kpi__head">
        <span className="kpi__tile" aria-hidden="true"><Icon name={icon} fill /></span>
        <span className="kpi__label">{label}</span>
      </span>
      <span className="kpi__row">
        <b className="kpi__value">{value}</b>
        <Sparkline values={series} />
      </span>
      {delta !== null && delta !== undefined && (
        <span className="kpi__foot">
          {delta === 'new'
            ? <span className="kpi__delta up"><Icon name="trending_up" />New</span>
            : <span className={`kpi__delta ${delta >= 0 ? 'up' : 'down'}`}><Icon name={delta >= 0 ? 'trending_up' : 'trending_down'} />{delta >= 0 ? '+' : ''}{delta}%</span>}
          <span>vs last month</span>
        </span>
      )}
    </button>
  );
}

const GOAL_KEY = 'dastak-admin-monthly-goal';

function MonthlyGoal({ earned, suggested }) {
  const [goal, setGoal] = useState(() => Number(store('get', GOAL_KEY)) || suggested);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const share = goal ? Math.min(100, Math.round((earned / goal) * 100)) : 0;
  const save = (event) => {
    event.preventDefault();
    const value = Math.round(Number(draft));
    if (!(value > 0)) return;
    store('set', GOAL_KEY, String(value));
    setGoal(value);
    setEditing(false);
  };
  return (
    <section className="card goal">
      <header className="goal__head">
        <span className="kpi__tile" aria-hidden="true"><Icon name="flag" fill /></span>
        <div><h2>Monthly goal</h2><p>Revenue this month</p></div>
        <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => { setDraft(String(goal)); setEditing((value) => !value); }} aria-label="Set goal" title="Set goal"><Icon name="edit" /></button>
      </header>
      {editing ? (
        <form className="goal__form" onSubmit={save}>
          <label className="field"><span className="label">Target (PKR)</span><input className="input" type="number" min="1" step="1" inputMode="numeric" value={draft} onChange={(event) => setDraft(event.target.value)} autoFocus /></label>
          <button type="submit" className="btn btn-primary btn-sm" disabled={!(Number(draft) > 0)}>Save</button>
        </form>
      ) : (
        <>
          <p className="goal__figure"><b>{money(earned)}</b></p>
          <p className="goal__of"><span>of target</span> <span>{money(goal)}</span></p>
          <div className="goal__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share}><i style={{ width: `${share}%` }} /></div>
          <p className="goal__foot"><span><b>{share}%</b> <span>reached</span></span>{earned < goal ? <span><b>{money(goal - earned)}</b> <span>remaining</span></span> : <span className="goal__done"><Icon name="check_circle" fill /><span>Goal reached</span></span>}</p>
        </>
      )}
    </section>
  );
}

function Overview({ data, go, mutate }) {
  const [tab, setTab] = useState('overview');
  const metrics = data.metrics || {};
  const counts = (data.bookingCounts || []).filter((row) => row.count > 0);
  const totalJobs = counts.reduce((sum, row) => sum + row.count, 0);
  const monthLabel = (row) => new Date(row._id.year, row._id.month - 1).toLocaleDateString('en-PK', { month: 'short' });
  const trend = (data.revenueTrend || []).map((row) => ({ label: monthLabel(row), value: row.amount }));
  const previousTrend = (data.previousRevenueTrend || []).map((row) => ({ label: `${monthLabel(row)} ${row._id.year}`, value: row.amount }));
  const monthly = data.monthly || [];
  const series = (key) => monthly.map((row) => row[key] || 0);
  const revenueValues = trend.map((row) => row.value);
  const periodTotal = revenueValues.reduce((sum, value) => sum + value, 0);
  const previousTotal = previousTrend.reduce((sum, row) => sum + row.value, 0);
  const periodChange = previousTotal ? Math.round(((periodTotal - previousTotal) / previousTotal) * 100) : null;
  const pending = (data.pendingCompanies || []).length;
  const groups = DONUT_GROUPS.map(([name, statuses, color]) => ({ name, color, count: counts.filter((row) => statuses.includes(row._id)).reduce((sum, row) => sum + row.count, 0) }));
  const earned = revenueValues[revenueValues.length - 1] || 0;
  const lastMonth = revenueValues[revenueValues.length - 2] || 0;
  const suggested = Math.max(50000, Math.ceil((Math.max(lastMonth, earned) * 1.2) / 10000) * 10000);
  const range = data.revenueTrend?.length ? `${new Date(data.revenueTrend[0]._id.year, data.revenueTrend[0]._id.month - 1).toLocaleDateString('en-PK', { month: 'short', year: 'numeric' })} – ${new Date().toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: 'numeric' })}` : '';

  return (
    <>
      <div className="ov-toolbar">
        <div className="seg" role="tablist" aria-label="Overview view">
          {[['overview', 'Overview'], ['performance', 'Performance']].map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'is-active' : ''} onClick={() => setTab(id)}>{label}</button>)}
        </div>
        <div className="ov-toolbar__right">
          {range && <span className="date-chip"><Icon name="calendar_month" />{range}</span>}
          <button type="button" className="btn btn-primary btn-sm" onClick={() => go('requests')}><Icon name="approval" />Approvals{pending > 0 && <span className="btn-count">{pending}</span>}</button>
        </div>
      </div>

      {tab === 'overview' ? (
        <>
          <div className="kpis kpis--4">
            <Kpi icon="payments" tone="blue" label="Total revenue" value={money(Math.round(metrics.revenue || 0))} delta={monthDelta(revenueValues)} series={revenueValues} onClick={() => go('payments')} />
            <Kpi icon="work" tone="violet" label="Jobs" value={Number(metrics.jobs || 0).toLocaleString('en-PK')} delta={monthDelta(series('jobs'))} series={series('jobs')} onClick={() => go('bookings')} />
            <Kpi icon="group" tone="teal" label="Customers" value={Number(metrics.customers || 0).toLocaleString('en-PK')} delta={monthDelta(series('customers'))} series={series('customers')} onClick={() => go('users')} />
            <Kpi icon="domain" tone="amber" label="Companies" value={Number(metrics.companies || 0).toLocaleString('en-PK')} delta={monthDelta(series('companies'))} series={series('companies')} onClick={() => go('companies')} />
          </div>

          <div className="ov-grid">
            <section className="card">
              <header className="card-header">
                <div><h2>Revenue trend</h2><p>Recorded payments by month</p></div>
                <div className="card-header__figure">
                  <b>{money(periodTotal)}</b>
                  {periodChange !== null && <small><em className={periodChange >= 0 ? 'up' : 'down'}>{periodChange >= 0 ? '+' : ''}{periodChange}%</em><span>vs previous period</span></small>}
                </div>
              </header>
              <div className="chart-legend"><span><i className="chart-legend__line" />This period</span><span><i className="chart-legend__dash" />Previous period</span></div>
              {trend.length ? <AreaChart rows={trend} previous={previousTrend} /> : <Empty icon="monitoring" title="No payments recorded yet" />}
            </section>
            <section className="card">
              <header className="card-header"><div><h2>Jobs by status</h2><p>All jobs across every company</p></div></header>
              {totalJobs ? (
                <div className="donut-card">
                  <Donut groups={groups} total={totalJobs} />
                  <ul className="donut-legend">
                    {groups.map((group) => {
                      const percent = Math.round((group.count / totalJobs) * 100);
                      return (
                        <li key={group.name}>
                          <span className="donut-legend__top"><i style={{ background: group.color }} /><span className="donut-legend__name">{group.name}</span><b>{percent}%</b></span>
                          <span className="donut-legend__bar"><i style={{ width: `${percent}%`, background: group.color }} /></span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : <Empty icon="work" title="No jobs yet" />}
            </section>
          </div>

          <div className="ov-grid">
            <DataTable
              title="Recent bookings"
              subtitle="The latest jobs across all companies"
              actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => go('bookings')}>View all<Icon name="arrow_forward" /></button>}
              headers={['Customer', 'Service', 'Status', 'Total']}
              rows={data.recentBookings || []}
              empty="No bookings yet"
              renderRow={(booking) => (
                <tr key={booking._id}>
                  <td><span className="person"><span className="avatar avatar--sm">{initials(booking.customerName)}</span><span><b>{booking.customerName || 'Customer'}</b><small className="mono">{booking.reference}</small></span></span></td>
                  <td>{booking.serviceSnapshot?.name}{booking.urgent && <span className="badge badge-danger" style={{ marginLeft: 6 }}>Urgent</span>}<small>{booking.company?.name}</small></td>
                  <td><Status value={booking.status} /></td>
                  <td className="num"><b>{money(booking.pricing?.finalTotal)}</b></td>
                </tr>
              )}
            />
            <MonthlyGoal key={suggested} earned={earned} suggested={suggested} />
          </div>
        </>
      ) : (
        <>
          <div className="kpis kpis--4">
            <Kpi icon="star" tone="amber" label="Average rating" value={Number(metrics.averageRating || 0).toFixed(1)} onClick={() => go('reviews')} />
            <Kpi icon="engineering" tone="teal" label="Staff active now" value={Number(metrics.activeTechnicians || 0).toLocaleString('en-PK')} onClick={() => go('bookings')} />
            <Kpi icon="support_agent" tone="violet" label="Open support tickets" value={Number(metrics.openSupport || 0).toLocaleString('en-PK')} onClick={() => go('support')} />
            <Kpi icon="approval" tone="blue" label="Waiting for approval" value={pending} onClick={() => go('requests')} />
          </div>
          <div className="ov-grid">
            <section className="card">
              <header className="card-header"><div><h2>Job pipeline</h2><p>{totalJobs.toLocaleString('en-PK')} jobs by exact status</p></div></header>
              {counts.length ? (
                <div className="pipeline">
                  <div className="pipeline__bar" role="img" aria-label="Jobs by status">
                    {counts.map((row) => <i key={row._id} title={`${row._id}: ${row.count}`} style={{ flexGrow: row.count, background: PIPELINE_COLORS[row._id] || 'rgb(var(--line-strong))' }} />)}
                  </div>
                  <ul className="pipeline__list">
                    {counts.map((row) => (
                      <li key={row._id}>
                        <span className="pipeline__dot" style={{ background: PIPELINE_COLORS[row._id] || 'rgb(var(--line-strong))' }} />
                        <span className="pipeline__name">{row._id}</span>
                        <b>{row.count.toLocaleString('en-PK')}</b>
                        <small>{Math.round((row.count / totalJobs) * 100)}%</small>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : <Empty icon="work" title="No jobs yet" />}
            </section>
            <section className="card">
              <header className="card-header"><div><h2>Waiting for approval</h2><p>Oldest first</p></div><button type="button" className="btn btn-secondary btn-sm" onClick={() => go('requests')}>Open queue</button></header>
              {pending ? (
                <ul className="list">
                  {data.pendingCompanies.map((company) => (
                    <li key={company._id}>
                      <span className="avatar">{initials(company.name)}</span>
                      <span className="grow"><b>{company.name}</b><small>{company.city} · {date(company.createdAt)}</small></span>
                      <button type="button" className="btn btn-success btn-sm" onClick={() => mutate(`/companies/${company._id}/status`, { status: 'approved', version: company.approvalVersion }, { title: `Approve ${company.name}?`, message: 'The company becomes visible to customers and its workspace opens immediately.', confirm: 'Approve' })}>Approve</button>
                    </li>
                  ))}
                </ul>
              ) : <Empty icon="task_alt" title="Queue is empty">New registrations will show up here.</Empty>}
            </section>
          </div>
        </>
      )}
    </>
  );
}

function Requests({ data, mutate, openDocument }) {
  return (
    <DataTable
      title="Registration requests"
      subtitle="Review each company's license before approving."
      headers={['Company', 'Owner', 'City', 'Document', 'Submitted', 'Status', '']}
      rows={data.companies || []}
      searchKeys={(company) => [company.name, company.email, company.city, company.owner?.name]}
      empty="No registrations waiting"
      emptyIcon="task_alt"
      actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadCsv('company-requests', data.companies)}><Icon name="download" />Export</button>}
      renderRow={(company) => (
        <tr key={company._id}>
          <td><b>{company.name}</b><small>{company.email}</small></td>
          <td>{company.owner?.name || '—'}<small>{company.owner?.email}</small></td>
          <td>{company.city || '—'}</td>
          <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => openDocument(company)}><Icon name="description" />View license</button></td>
          <td className="date">{date(company.createdAt)}</td>
          <td><Status value={company.approvalStatus} /></td>
          <td>
            <div className="actions">
              <button type="button" className="btn btn-success btn-sm" onClick={() => mutate(`/companies/${company._id}/status`, { status: 'approved', version: company.approvalVersion }, { title: `Approve ${company.name}?`, message: 'The company becomes visible to customers and its workspace opens immediately.', confirm: 'Approve' })}>Approve</button>
              {company.approvalStatus !== 'rejected' && <button type="button" className="btn btn-danger btn-sm" onClick={() => mutate(`/companies/${company._id}/status`, { status: 'rejected', version: company.approvalVersion }, { title: `Reject ${company.name}?`, message: 'The owner is notified and their sessions are signed out.', confirm: 'Reject', danger: true })}>Reject</button>}
            </div>
          </td>
        </tr>
      )}
    />
  );
}

function Visibility({ company }) {
  return company.clientVisible ? <Status value="visible" /> : <span className="badge badge-neutral"><Icon name="visibility_off" />{company.approvalStatus === 'approved' ? (company.clientListed === false ? 'Unlisted' : 'Owner blocked') : 'Not approved'}</span>;
}

function Companies({ data, mutate }) {
  return (
    <DataTable
      title="Company registry"
      headers={['Company', 'Owner', 'City', 'Approval', 'Customer visibility', 'Rating', '']}
      rows={data.companies || []}
      searchKeys={(company) => [company.name, company.email, company.city, company.owner?.name, company.approvalStatus]}
      actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadCsv('companies', data.companies)}><Icon name="download" />Export</button>}
      renderRow={(company) => (
        <tr key={company._id}>
          <td><b>{company.name}</b><small>{company.email}</small></td>
          <td>{company.owner?.name || '—'}<small>{company.owner?.email}</small></td>
          <td>{company.city}</td>
          <td><Status value={company.approvalStatus} /></td>
          <td><Visibility company={company} /></td>
          <td className="num">{Number(company.rating || 0).toFixed(1)} <span className="subtle">({company.reviewCount || 0})</span></td>
          <td><div className="actions">{company.approvalStatus === 'approved'
            ? <button type="button" className="btn btn-danger btn-sm" onClick={() => mutate(`/companies/${company._id}/status`, { status: 'suspended', version: company.approvalVersion }, { title: `Suspend ${company.name}?`, message: 'The company disappears from the marketplace and its team is signed out.', confirm: 'Suspend', danger: true })}>Suspend</button>
            : <button type="button" className="btn btn-success btn-sm" onClick={() => mutate(`/companies/${company._id}/status`, { status: 'approved', version: company.approvalVersion }, { title: `Approve ${company.name}?`, message: 'The company becomes visible to customers.', confirm: 'Approve' })}>Approve</button>}</div></td>
        </tr>
      )}
    />
  );
}

function Access({ data, mutate }) {
  return (
    <DataTable
      title="Access and marketplace listing"
      subtitle="Suspending blocks the owner's portal. Unlisting only hides the company from customers and keeps its records."
      headers={['Company', 'Owner account', 'Marketplace', 'Portal access', '']}
      rows={data.companies || []}
      searchKeys={(company) => [company.name, company.email, company.city, company.owner?.name]}
      renderRow={(company) => (
        <tr key={company._id}>
          <td><b>{company.name}</b><small>{company.city} · {company.email}</small></td>
          <td>{company.owner?.name || '—'}<small>{company.owner?.email}</small></td>
          <td><Visibility company={company} /></td>
          <td><Status value={company.owner?.status || 'suspended'} /></td>
          <td>
            <div className="actions">
              {company.owner?.status === 'active'
                ? <button type="button" className="btn btn-danger btn-sm" onClick={() => mutate(`/companies/${company._id}/status`, { status: 'suspended', version: company.approvalVersion }, { title: `Block ${company.name}'s portal?`, message: 'Their team is signed out and the company is hidden.', confirm: 'Block access', danger: true })}>Block access</button>
                : <button type="button" className="btn btn-success btn-sm" onClick={() => mutate(`/companies/${company._id}/status`, { status: 'approved', version: company.approvalVersion }, { title: `Restore ${company.name}?`, message: 'The owner can sign in again and the company is approved.', confirm: 'Restore access' })}>Restore access</button>}
              {company.clientListed !== false
                ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => mutate(`/companies/${company._id}/listing`, { clientListed: false }, { title: `Unlist ${company.name}?`, message: 'Customers can no longer find or book this company. Its workspace keeps working.', confirm: 'Unlist' })}>Unlist</button>
                : <button type="button" className="btn btn-secondary btn-sm" onClick={() => mutate(`/companies/${company._id}/listing`, { clientListed: true }, { title: `List ${company.name}?`, message: 'The company becomes discoverable again.', confirm: 'List company' })}>List</button>}
            </div>
          </td>
        </tr>
      )}
    />
  );
}

function Bookings({ data }) {
  return (
    <DataTable
      title="All jobs"
      headers={['Reference', 'Company', 'Customer', 'Service', 'Status', 'Amount', 'Scheduled']}
      rows={(data.bookings || []).filter((booking) => booking.serviceSnapshot?.category !== 'Inquiry')}
      searchKeys={(booking) => [booking.reference, booking.company?.name, booking.customer?.name, booking.customerName, booking.serviceSnapshot?.name, booking.status]}
      actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadCsv('jobs', data.bookings, [['Reference', (r) => r.reference], ['Company', (r) => r.company?.name], ['Customer', (r) => r.customer?.name || r.customerName], ['Service', (r) => r.serviceSnapshot?.name], ['Status', (r) => r.status], ['Cancellation reason', (r) => r.cancellationReason || ''], ['Urgent', (r) => (r.urgent ? 'yes' : '')], ['Amount', (r) => r.pricing?.finalTotal], ['Scheduled', (r) => r.scheduledAt]])}><Icon name="download" />Export</button>}
      renderRow={(booking) => <tr key={booking._id}><td className="mono">{booking.reference}{booking.urgent && <small><span className="badge badge-danger">Urgent</span></small>}</td><td>{booking.company?.name}</td><td>{booking.customer?.name || booking.customerName}<small>{booking.customer?.email}</small></td><td>{booking.items?.length > 1 ? booking.items.map((item) => `${item.quantity > 1 ? `${item.quantity} × ` : ''}${item.name}`).join(', ') : booking.serviceSnapshot?.name}</td><td><Status value={booking.status} />{booking.status === 'Cancelled' && booking.cancellationReason && <small style={{ maxWidth: 260, whiteSpace: 'normal' }}>{booking.cancelledBy === 'customer' ? 'Customer' : booking.cancelledBy === 'company' ? 'Business' : 'Reason'}: {booking.cancellationReason}</small>}</td><td className="num">{money(booking.pricing?.finalTotal)}</td><td className="date">{date(booking.scheduledAt)}</td></tr>}
    />
  );
}

function Payments({ data }) {
  const totals = data.totals || {};
  const ledger = data.payments || [];
  return (
    <>
      <div className="metrics" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <Metric icon="payments" label="Recorded revenue" value={money(totals.revenue)} hint={`${totals.recorded || 0} recorded payments`} tone="success" />
        <Metric icon="receipt_long" label="Payments" value={totals.payments ?? ledger.length} hint="All statuses" />
        <Metric icon="domain" label="Earning companies" value={totals.companies ?? (data.companyRevenue || []).length} tone="info" />
      </div>
      <DataTable
        title="Revenue by company"
        subtitle={totals.companies > (data.companyRevenue || []).length ? `Top ${(data.companyRevenue || []).length} of ${totals.companies} earning companies` : undefined}
        headers={['Company', 'City', 'Payments', 'Revenue']}
        rows={data.companyRevenue || []}
        searchKeys={(row) => [row.company?.name, row.company?.city]}
        actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadCsv('company-revenue', data.companyRevenue, [['Company', (r) => r.company?.name], ['City', (r) => r.company?.city], ['Payments', (r) => r.payments], ['Revenue', (r) => r.revenue]])}><Icon name="download" />Export</button>}
        renderRow={(row) => <tr key={row.companyId}><td><b>{row.company?.name}</b></td><td>{row.company?.city}</td><td className="num">{row.payments}</td><td className="num"><b>{money(row.revenue)}</b></td></tr>}
      />
      <DataTable
        title="Payment ledger"
        subtitle={totals.payments > ledger.length ? `Latest ${ledger.length} of ${totals.payments} payments` : undefined}
        headers={['Payment', 'Booking', 'Company', 'Customer', 'Method', 'Status', 'Amount', 'Recorded']}
        rows={data.payments || []}
        searchKeys={(payment) => [payment.reference, payment.booking?.reference, payment.company?.name, payment.customer?.name, payment.method]}
        renderRow={(payment) => <tr key={payment._id}><td className="mono">{payment.reference}</td><td className="mono">{payment.booking?.reference}</td><td>{payment.company?.name}</td><td>{payment.customer?.name}</td><td style={{ textTransform: 'capitalize' }}>{payment.method}</td><td><Status value={payment.status} /></td><td className="num">{money(payment.amount)}</td><td className="date">{date(payment.recordedAt)}</td></tr>}
      />
    </>
  );
}

function Reviews({ data }) {
  return (
    <DataTable
      title="Ratings and reviews"
      headers={['Rating', 'Company', 'Customer', 'Booking', 'Review', 'Status', 'Date']}
      rows={data.reviews || []}
      searchKeys={(review) => [review.company?.name, review.customer?.name, review.comment, review.booking?.reference]}
      actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadCsv('reviews', data.reviews, [['Rating', (r) => r.rating], ['Company', (r) => r.company?.name], ['Customer', (r) => r.customer?.name], ['Review', (r) => r.comment], ['Date', (r) => r.createdAt]])}><Icon name="download" />Export</button>}
      renderRow={(review) => <tr key={review._id}><td><b className="num">★ {review.rating}</b></td><td>{review.company?.name}<small>{review.company?.city}</small></td><td>{review.customer?.name}<small>{review.customer?.email}</small></td><td className="mono">{review.booking?.reference || '—'}</td><td className="wrap">{review.comment}</td><td><Status value={review.published ? 'published' : 'hidden'} /></td><td className="date">{date(review.createdAt)}</td></tr>}
    />
  );
}

function SetPasswordModal({ account, onClose }) {
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setPassword(''); setConfirm(''); setError(''); setShown(false); }, [account]);
  const generate = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(9));
    const value = `Dastak-${btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, '').slice(0, 10)}!7`;
    setPassword(value); setConfirm(value); setShown(true);
  };
  const submit = async (event) => {
    event.preventDefault();
    const weak = signupPasswordProblem(password);
    if (weak) { setError(weak); return; }
    if (password !== confirm) { setError('The passwords do not match.'); return; }
    setBusy(true); setError('');
    try {
      await api(`/users/${account._id}/password`, { method: 'PATCH', body: JSON.stringify({ password }) });
      toast(`New password saved for ${account.email}. Share it with them securely.`);
      onClose();
    } catch (requestError) { setError(requestError.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={Boolean(account)} onClose={onClose} title={`Set password for ${account?.name || ''}`} description={`${account?.email || ''} will be signed out everywhere and must use this new password.`}
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button type="submit" form="set-password" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button></>}>
      <form id="set-password" onSubmit={submit} style={{ display: 'grid', gap: 14 }}>
        <label className="field"><span className="label">New password</span><span className="password"><input className="input" type={shown ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" required autoFocus /><button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => setShown((value) => !value)} aria-label={shown ? 'Hide password' : 'Show password'}><Icon name={shown ? 'visibility_off' : 'visibility'} /></button></span></label>
        <label className="field"><span className="label">Confirm password</span><input className="input" type={shown ? 'text' : 'password'} value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="new-password" required /></label>
        <button type="button" className="btn btn-ghost btn-sm" style={{ justifySelf: 'start' }} onClick={generate}><Icon name="key" />Generate a strong password</button>
        {error && <p className="alert"><Icon name="error" />{error}</p>}
      </form>
    </Modal>
  );
}

function Users({ data, mutate }) {
  const [resetting, setResetting] = useState(null);
  return (
    <>
    <SetPasswordModal account={resetting} onClose={() => setResetting(null)} />
    <DataTable
      title="Customer and company users"
      headers={['User', 'Role', 'Company', 'Status', 'Last sign-in', '']}
      rows={data.users || []}
      searchKeys={(account) => [account.name, account.email, account.role, account.company?.name, account.status]}
      actions={<button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadCsv('users', data.users, [['Name', (r) => r.name], ['Email', (r) => r.email], ['Role', (r) => r.role], ['Company', (r) => r.company?.name], ['Status', (r) => r.status], ['Last login', (r) => r.lastLoginAt]])}><Icon name="download" />Export</button>}
      renderRow={(account) => (
        <tr key={account._id}>
          <td><div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span className="avatar">{initials(account.name)}</span><span><b>{account.name}</b><small>{account.email}</small></span></div></td>
          <td><Status value={account.role} /></td>
          <td>{account.company?.name || '—'}</td>
          <td><Status value={account.status} /></td>
          <td className="date">{date(account.lastLoginAt)}</td>
          <td><div className="actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setResetting(account)}><Icon name="key" />Set password</button>
            {account.status === 'active'
              ? <button type="button" className="btn btn-danger btn-sm" onClick={() => mutate(`/users/${account._id}/status`, { status: 'suspended' }, { title: `Suspend ${account.name}?`, message: 'They are signed out everywhere and cannot sign in until reactivated.', confirm: 'Suspend', danger: true })}>Suspend</button>
              : <button type="button" className="btn btn-success btn-sm" onClick={() => mutate(`/users/${account._id}/status`, { status: 'active' }, { title: `Reactivate ${account.name}?`, confirm: 'Reactivate' })}>Reactivate</button>}
          </div></td>
        </tr>
      )}
    />
    </>
  );
}

function Support({ data, mutate, api, toast, reload }) {
  const [open, setOpen] = useState(null);
  const [replying, setReplying] = useState(null);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const emailOf = (request) => request?.contactEmail || request?.createdBy?.email || '';
  const replyProblem = reply.trim().length < 2 || !/\p{L}{2}/u.test(reply) ? 'Write a reply first' : reply.length > 4000 ? 'Keep the reply under 4,000 characters' : '';
  const send = async (resolveAfter) => {
    setBusy(true);
    try {
      const result = await api(`/support/${replying._id}/reply`, { method: 'POST', body: JSON.stringify({ message: reply.trim() }) });
      if (resolveAfter) await api(`/support/${replying._id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'resolved' }) });
      toast(result.delivered ? `Reply emailed to ${emailOf(replying)}${resolveAfter ? ' and marked resolved' : ''}` : `${result.notice}${resolveAfter ? '. Marked resolved' : ''}`);
      setReplying(null);
      reload();
    } catch (error) { toast(error.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <>
      <DataTable
        title="Support requests"
        subtitle="From the website contact form and signed-in users. Replies are emailed to the sender."
        headers={['Subject', 'From', 'Message', 'Status', 'Received', '']}
        rows={data.requests || []}
        searchKeys={(request) => [request.subject, request.message, request.contactName, request.contactEmail, request.createdBy?.name]}
        empty="No support requests"
        emptyIcon="support_agent"
        renderRow={(request) => (
          <tr key={request._id}>
            <td><b>{request.subject}</b>{request.replies?.length ? <small>{request.replies.length} repl{request.replies.length === 1 ? 'y' : 'ies'} sent · last {date(request.replies[request.replies.length - 1].sentAt)}</small> : <small>No reply yet</small>}</td>
            <td>{request.createdBy?.name || request.contactName || '—'}<small>{emailOf(request)}</small></td>
            <td className="wrap"><button type="button" className="btn btn-ghost btn-sm" style={{ height: 'auto', padding: 0, textAlign: 'left', whiteSpace: 'normal', fontWeight: 400 }} onClick={() => setOpen(request)}>{String(request.message).slice(0, 120)}{String(request.message).length > 120 ? '…' : ''}</button></td>
            <td><Status value={request.status} /></td>
            <td className="date">{date(request.createdAt)}</td>
            <td><div className="actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setReply(''); setReplying(request); }}><Icon name="reply" />Reply</button>
              <button type="button" className={`btn btn-sm ${request.status === 'open' ? 'btn-success' : 'btn-secondary'}`} onClick={() => mutate(`/support/${request._id}/status`, { status: request.status === 'open' ? 'resolved' : 'open' }, null)}>{request.status === 'open' ? 'Mark resolved' : 'Reopen'}</button>
            </div></td>
          </tr>
        )}
      />
      <Modal open={Boolean(open)} onClose={() => setOpen(null)} title={open?.subject} description={`${open?.createdBy?.name || open?.contactName || ''} · ${emailOf(open)}`}>
        <p style={{ whiteSpace: 'pre-line', lineHeight: 1.7 }}>{open?.message}</p>
        {(open?.replies || []).map((item) => (
          <div key={item._id || item.sentAt} style={{ marginTop: 12, padding: 12, borderRadius: 12, border: '1px solid rgb(var(--line))' }}>
            <small className="subtle">{item.delivered === false ? 'Reply saved (email not sent)' : `Reply emailed to ${item.to}`} · {date(item.sentAt)}</small>
            <p style={{ whiteSpace: 'pre-line', margin: '6px 0 0' }}>{item.message}</p>
          </div>
        ))}
      </Modal>
      <Modal
        open={Boolean(replying)}
        onClose={() => setReplying(null)}
        title={`Reply to ${replying?.createdBy?.name || replying?.contactName || 'sender'}`}
        description={emailOf(replying) ? `Emailed to ${emailOf(replying)} when email is set up; always saved here` : 'Saved on this message (no email address to send to)'}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setReplying(null)}>Cancel</button>
          <button type="button" className="btn btn-secondary" disabled={busy || Boolean(replyProblem)} onClick={() => send(false)}>{busy ? 'Sending…' : 'Send reply'}</button>
          {replying?.status === 'open' && <button type="button" className="btn btn-success" disabled={busy || Boolean(replyProblem)} onClick={() => send(true)}>{busy ? 'Sending…' : 'Send and mark resolved'}</button>}
        </>}
      >
        <div style={{ display: 'grid', gap: 12 }}>
          <pre className="transcript" style={{ whiteSpace: 'pre-wrap' }}>{replying?.message}</pre>
          <label className="field"><span className="label">Your reply</span><textarea className="textarea" rows={6} maxLength={4000} value={reply} onChange={(event) => setReply(event.target.value)} placeholder="Write your answer. It is emailed to the sender." />{reply && replyProblem ? <small style={{ color: 'rgb(var(--danger))' }}>{replyProblem}</small> : null}</label>
        </div>
      </Modal>
    </>
  );
}

const duration = (seconds = 0) => {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes}m` : `${minutes}m`;
};

// System traffic: requests per minute over the last hour, errors, response
// time, the busiest routes and live connections. Refreshes every 10 seconds.
function Health({ data: initial }) {
  const [data, setData] = useState(initial);
  useEffect(() => {
    let active = true;
    const load = async () => { try { const next = await api('/traffic'); if (active) setData(next); } catch { /* keep the last numbers */ } };
    const id = window.setInterval(load, 10000);
    return () => { active = false; window.clearInterval(id); };
  }, []);
  const hour = data?.lastHour || {};
  const perMinute = data?.perMinute || [];
  const peak = Math.max(1, ...perMinute.map((row) => row.requests));
  const errorRate = hour.requests ? Math.round((hour.errors / hour.requests) * 1000) / 10 : 0;
  return (
    <>
      <div className="metrics" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
        <Metric icon="speed" label="Requests last minute" value={(data?.lastMinute || 0).toLocaleString()} hint="API calls" />
        <Metric icon="timeline" label="Requests last hour" value={(hour.requests || 0).toLocaleString()} hint={`Average ${hour.averageMs || 0} ms`} tone="info" />
        <Metric icon="error" label="Server errors" value={(hour.errors || 0).toLocaleString()} hint={`${errorRate}% of requests in the last hour`} tone={hour.errors ? 'warning' : 'success'} />
        <Metric icon="sensors" label="Live connections" value={(data?.liveConnections || 0).toLocaleString()} hint="Open app and console windows" tone="success" />
      </div>
      <section className="card">
        <header className="card-header"><div><h2>Requests per minute</h2><p>Last 60 minutes on this server, updated every 10 seconds</p></div></header>
        <div role="img" aria-label="Requests per minute for the last hour" style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 140, padding: '8px 20px 16px' }}>
          {perMinute.map((row) => (
            <div key={row.at} title={`${new Date(row.at).toLocaleTimeString('en-PK', { hour: 'numeric', minute: '2-digit' })}: ${row.requests} requests${row.errors ? `, ${row.errors} errors` : ''}`}
              style={{ flex: 1, minWidth: 2, height: `${Math.max(2, (row.requests / peak) * 100)}%`, borderRadius: 2, background: row.errors ? 'rgb(var(--danger))' : 'rgb(var(--brand))', opacity: row.requests ? 1 : 0.25 }} />
          ))}
        </div>
      </section>
      <DataTable
        title="Busiest routes"
        subtitle="Last hour"
        headers={['Route', 'Requests']}
        rows={data?.topRoutes || []}
        searchKeys={(row) => [row.route]}
        empty="No traffic yet."
        emptyIcon="timeline"
        renderRow={(row) => <tr key={row.route}><td className="mono">{row.route}</td><td className="num">{row.count.toLocaleString()}</td></tr>}
      />
    </>
  );
}

const EXPORTS = [
  ['companies', 'domain', 'Companies', '/companies', 'companies', [['Name', (r) => r.name], ['City', (r) => r.city], ['Owner', (r) => r.owner?.name], ['Owner email', (r) => r.owner?.email], ['Approval', (r) => r.approvalStatus], ['Rating', (r) => r.rating], ['Created', (r) => r.createdAt]]],
  ['jobs', 'work', 'Jobs', '/bookings', 'bookings', [['Reference', (r) => r.reference], ['Company', (r) => r.company?.name], ['Customer', (r) => r.customerName], ['Service', (r) => r.serviceSnapshot?.name], ['Status', (r) => r.status], ['Total', (r) => r.pricing?.finalTotal], ['Scheduled', (r) => r.scheduledAt]]],
  ['payments', 'payments', 'Payments', '/payments', 'payments', [['Payment', (r) => r.reference], ['Booking', (r) => r.booking?.reference], ['Company', (r) => r.company?.name], ['Customer', (r) => r.customer?.name], ['Method', (r) => r.method], ['Status', (r) => r.status], ['Amount', (r) => r.amount], ['Recorded', (r) => r.recordedAt]]],
  ['reviews', 'star', 'Reviews', '/reviews', 'reviews', [['Rating', (r) => r.rating], ['Company', (r) => r.company?.name], ['Customer', (r) => r.customer?.name], ['Comment', (r) => r.comment], ['Published', (r) => r.published], ['Created', (r) => r.createdAt]]],
  ['users', 'group', 'Users', '/users', 'users', [['Name', (r) => r.name], ['Email', (r) => r.email], ['Role', (r) => r.role], ['Status', (r) => r.status], ['Last sign-in', (r) => r.lastLoginAt], ['Created', (r) => r.createdAt]]],
  ['support', 'support_agent', 'Support requests', '/support', 'requests', [['Name', (r) => r.contactName || r.createdBy?.name], ['Email', (r) => r.contactEmail || r.createdBy?.email], ['Subject', (r) => r.subject], ['Message', (r) => r.message], ['Status', (r) => r.status], ['Created', (r) => r.createdAt]]],
];

function Reports({ data }) {
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const metrics = data.metrics || {};
  const counts = [...(data.bookingCounts || [])].sort((a, b) => b.count - a.count);
  const totalJobs = counts.reduce((sum, row) => sum + row.count, 0);
  const done = counts.filter((row) => ['Completed', 'Paid'].includes(row._id)).reduce((sum, row) => sum + row.count, 0);
  const cancelled = counts.find((row) => row._id === 'Cancelled')?.count || 0;
  const companies = data.companyCounts || [];
  const totalCompanies = companies.reduce((sum, row) => sum + row.count, 0);
  const approved = companies.find((row) => row._id === 'approved')?.count || 0;
  // One decimal place so a near-total share never rounds up to 100%.
  const percent = (part, whole) => (whole ? `${Number(((part / whole) * 100).toFixed(1))}%` : '—');
  const months = (data.revenueTrend || []).map((row, index, list) => {
    const previous = list[index - 1]?.amount;
    return {
      label: new Date(row._id.year, row._id.month - 1).toLocaleDateString('en-PK', { month: 'long', year: 'numeric' }),
      amount: row.amount,
      change: previous ? Math.round(((row.amount - previous) / previous) * 100) : null,
    };
  }).reverse();

  const exportData = async ([kind, , label, path, key, columns]) => {
    setBusy(kind);
    try {
      const rows = (await api(path))[key] || [];
      if (!rows.length) toast(`No ${label.toLowerCase()} to export yet`, 'error');
      else { downloadCsv(kind, rows, columns); toast(`${label} exported (${rows.length} rows)`); }
    } catch (requestError) { toast(requestError.message, 'error'); }
    setBusy('');
  };

  return (
    <>
      <div className="metrics">
        <Metric icon="task_alt" label="Completion rate" value={percent(done, totalJobs)} hint={`${done} of ${totalJobs} jobs completed or paid`} tone="success" />
        <Metric icon="cancel" label="Cancellation rate" value={percent(cancelled, totalJobs)} hint={`${cancelled} cancelled jobs`} tone="danger" />
        <Metric icon="receipt_long" label="Average payment" value={money(metrics.payments ? Math.round(metrics.revenue / metrics.payments) : 0)} hint={`${metrics.payments || 0} recorded payments`} />
        <Metric icon="verified" label="Approval rate" value={percent(approved, totalCompanies)} hint={`${approved} of ${totalCompanies} companies approved`} tone="info" />
        <Metric icon="star" label="Average rating" value={Number(metrics.averageRating || 0).toFixed(1)} hint={`${metrics.reviews || 0} published reviews`} tone="warning" />
      </div>
      <div className="grid-2">
        <section className="card">
          <header className="card-header"><div><h2>Monthly revenue</h2><p>Recorded payments, last six months</p></div></header>
          <div className="table-wrap"><table>
            <thead><tr><th>Month</th><th style={{ textAlign: 'right' }}>Revenue</th><th style={{ textAlign: 'right' }}>vs previous</th></tr></thead>
            <tbody>{months.map((row) => (
              <tr key={row.label}>
                <td>{row.label}</td>
                <td className="num" style={{ textAlign: 'right' }}><b>{money(row.amount)}</b></td>
                <td className="num" style={{ textAlign: 'right' }}>{row.change === null ? <span className="subtle">—</span> : <span className={row.change >= 0 ? 'trend-up' : 'trend-down'}><Icon name={row.change >= 0 ? 'trending_up' : 'trending_down'} />{row.change >= 0 ? '+' : ''}{row.change}%</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </section>
        <section className="card">
          <header className="card-header"><div><h2>Job status breakdown</h2><p>Share of all {totalJobs} jobs</p></div></header>
          <div className="bars">
            {counts.length ? counts.map((row) => <div className="bar-row" key={row._id}><span>{row._id}</span><span className="bar-track"><i style={{ width: `${totalJobs ? (row.count / totalJobs) * 100 : 0}%` }} /></span><b>{percent(row.count, totalJobs)}</b></div>) : <Empty icon="work" title="No jobs yet" />}
          </div>
        </section>
      </div>
      <section className="card">
        <header className="card-header"><div><h2>Data exports</h2><p>Download the full current record set as CSV</p></div></header>
        <div className="exports">
          {EXPORTS.map((entry) => (
            <button key={entry[0]} type="button" className="export-tile" disabled={Boolean(busy)} onClick={() => exportData(entry)}>
              <span className="metric-icon tone-brand"><Icon name={entry[1]} fill /></span>
              <span><b>{entry[2]}</b><small>{busy === entry[0] ? 'Preparing…' : 'CSV file'}</small></span>
              <Icon name="download" />
            </button>
          ))}
        </div>
      </section>
    </>
  );
}

function Settings({ user, onUpdate }) {
  const toast = useToast();
  const [form, setForm] = useState({ email: user.email, currentPassword: '', newPassword: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (!normalizeEmail(form.email)) { setError('Enter a valid Admin email address'); setBusy(false); return; }
      if (Boolean(form.currentPassword) !== Boolean(form.newPassword)) { setError('Both current and new password are required'); setBusy(false); return; }
      const weak = form.newPassword ? passwordProblem(form.newPassword, { email: form.email, name: user.name }) : null;
      if (weak) { setError(weak); setBusy(false); return; }
      const result = await api('/settings', { method: 'PUT', body: JSON.stringify(form) });
      onUpdate(result.user);
      setForm((current) => ({ ...current, email: result.user.email, currentPassword: '', newPassword: '' }));
      toast('Security settings saved. Other admin sessions were signed out.');
    } catch (requestError) { setError(requestError.message); }
    finally { setBusy(false); }
  };
  return (
    <section className="card" style={{ maxWidth: 640 }}>
      <header className="card-header"><div><h2>Admin identity and password</h2><p>Leave the password fields empty to keep the current password.</p></div></header>
      <form className="card-body" style={{ display: 'grid', gap: 14 }} onSubmit={submit}>
        <label className="field"><span className="label">Admin email</span><input className="input" type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} autoComplete="username" required /></label>
        <label className="field"><span className="label">Current password</span><input className="input" type="password" value={form.currentPassword} onChange={(event) => setForm({ ...form, currentPassword: event.target.value })} autoComplete="current-password" required={Boolean(form.newPassword)} /></label>
        <label className="field"><span className="label">New password</span><input className="input" type="password" value={form.newPassword} onChange={(event) => setForm({ ...form, newPassword: event.target.value })} autoComplete="new-password" placeholder="10+ characters, or a 16+ character passphrase" required={Boolean(form.currentPassword)} /></label>
        {error && <p className="alert"><Icon name="error" />{error}</p>}
        <div><button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save security settings'}</button></div>
      </form>
    </section>
  );
}

/* -------------------------------------------------------------------- app */
/** Top-bar bell: what needs a person right now, each a shortcut to its page. */
function NotificationBell({ items, go }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const total = items.reduce((sum, [, , count]) => sum + count, 0);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return (
    <div className="bell" ref={ref}>
      <button type="button" className="btn btn-ghost btn-icon" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-label="Notifications" title="Notifications">
        <Icon name="notifications" />{total > 0 && <span className="bell__dot">{total > 99 ? '99+' : total}</span>}
      </button>
      {open && (
        <div className="bell__menu" role="menu">
          <p className="bell__title">Notifications</p>
          {total ? items.filter(([, , count]) => count > 0).map(([icon, label, count, section]) => (
            <button key={section} type="button" role="menuitem" className="bell__item" onClick={() => { setOpen(false); go(section); }}>
              <span className="kpi__tile" aria-hidden="true"><Icon name={icon} fill /></span>
              <span className="bell__label">{label}</span>
              <b>{count}</b>
            </button>
          )) : <p className="bell__empty">Nothing needs you right now.</p>}
        </div>
      )}
    </div>
  );
}

function Console({ user, setUser }) {
  const toast = useToast();
  const [theme, toggleTheme] = useTheme();
  const [language, setLanguageState] = useState(savedLanguage);
  useEffect(() => { applyLanguage(language); }, [language]);
  const [section, setSection] = useState(() => { const hash = window.location.hash.slice(1); return IDS.has(hash) ? hash : 'overview'; });
  const [cache, setCache] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const [doc, setDoc] = useState(null);
  const [drawer, setDrawer] = useState(false);
  const [payTick, setPayTick] = useState(0);
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const sectionRef = useRef(section);
  sectionRef.current = section;

  const load = useCallback(async (id = sectionRef.current, quiet = false) => {
    const endpoint = ENDPOINT[id];
    if (!endpoint) return;
    if (!quiet) setLoading(true);
    try { const result = await api(endpoint); setCache((current) => ({ ...current, [endpoint]: result })); setError(''); }
    catch (requestError) {
      if (requestError.status === 401) { store('remove', TOKEN_KEY); setUser(null); return; }
      setError(requestError.message);
    } finally { if (!quiet) setLoading(false); }
  }, [setUser]);

  useEffect(() => {
    if (window.location.hash !== `#${section}`) window.history.replaceState(null, '', `#${section}`);
    load(section, Boolean(cache[ENDPOINT[section]]));
    setDrawer(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  useEffect(() => {
    const onHash = () => { const hash = window.location.hash.slice(1); if (IDS.has(hash)) setSection(hash); };
    const onFocus = () => load(sectionRef.current, true);
    window.addEventListener('hashchange', onHash);
    window.addEventListener('focus', onFocus);
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('focus', onFocus); };
  }, [load]);

  // Live: every platform event refreshes the open section (and the queue badge).
  useEffect(() => {
    const base = apiBase().replace(/\/api$/, '') || window.location.origin;
    const socket = io(base, { withCredentials: true, auth: { token: store('get', TOKEN_KEY) || '' }, transports: ['websocket', 'polling'] });
    let timer;
    const refresh = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { load(sectionRef.current, true); if (sectionRef.current !== 'overview') load('overview', true); }, 200); };
    socket.on('connect', () => { setConnected(true); refresh(); });
    socket.on('disconnect', () => setConnected(false));
    socket.on('platform:updated', refresh);
    // Raast payments: full details live, the check queue badge and a heads-up when a person is needed.
    socket.on('payment:event', (event) => {
      setPayTick((value) => value + 1);
      load('paychecks', true);
      const who = `${event?.reference || ''}${event?.customerName ? ` · ${event.customerName}` : ''}`;
      const amount = `Rs. ${Number(event?.receivedAmount ?? event?.payableAmount ?? 0).toLocaleString('en-PK', { minimumFractionDigits: 2 })}`;
      if (event?.type === 'payment:needs-review') toastRef.current(`Payment to check: ${who}, ${amount}${event.tid ? `, TID ${event.tid}` : ''}. The AI verifier takes over if nobody decides.`);
      else if (event?.type === 'payment:needs-manual-review') toastRef.current(`Needs a person: ${who}. ${event.aiReasoning || event.reviewReason || ''}`, 'error');
      else if (event?.type === 'payment:approved') toastRef.current(`Paid: ${who}, ${amount} (${event.verifiedByType === 'AI_AGENT' ? 'AI verifier' : 'human admin'})`);
    });
    return () => { window.clearTimeout(timer); socket.disconnect(); };
  }, [load]);

  useEffect(() => { if (!cache['/overview']) load('overview', true); }, [cache, load]);
  useEffect(() => { load('paychecks', true); }, [load]);

  const mutate = (path, body, prompt) => {
    const run = async () => {
      try {
        await api(path, { method: 'PATCH', body: JSON.stringify(body) });
        toast(prompt?.confirm ? `${prompt.confirm} — done` : 'Saved');
        setConfirmState(null);
        await load(sectionRef.current, true);
        load('overview', true);
      } catch (requestError) { toast(requestError.message, 'error'); setConfirmState((current) => current && { ...current, busy: false }); }
    };
    if (!prompt) { run(); return; }
    setConfirmState({ ...prompt, run });
  };

  const openDocument = async (company) => {
    try { const result = await api(`/companies/${company._id}/document`); setDoc({ company, document: result.document }); }
    catch (requestError) { toast(requestError.message, 'error'); }
  };

  const logout = async () => {
    try { await api('/auth/logout', { method: 'POST', body: '{}' }); } catch { /* signed out anyway */ }
    store('remove', TOKEN_KEY);
    setUser(null);
  };

  const data = cache[ENDPOINT[section]] || {};
  const ready = section === 'settings' || Boolean(cache[ENDPOINT[section]]);
  const pendingCount = (cache['/overview']?.pendingCompanies || []).length;
  const openTickets = cache['/overview']?.metrics?.openSupport || 0;
  const paymentChecks = (cache['/payment-checks']?.bookings || []).length;
  const title = FLAT.find(([id]) => id === section)?.[2];
  const titleIcon = FLAT.find(([id]) => id === section)?.[1];

  const body = useMemo(() => {
    if (!ready) return <div className="card card-body" style={{ display: 'grid', gap: 14 }}>{[0, 1, 2, 3, 4].map((key) => <Skeleton key={key} height={20} />)}</div>;
    switch (section) {
      case 'overview': return <Overview data={data} go={setSection} mutate={mutate} />;
      case 'reports': return <Reports data={data} />;
      case 'requests': return <Requests data={data} mutate={mutate} openDocument={openDocument} />;
      case 'companies': return <Companies data={data} mutate={mutate} />;
      case 'removal': return <Access data={data} mutate={mutate} />;
      case 'bookings': return <Bookings data={data} />;
      case 'payments': return <Payments data={data} />;
      case 'paychecks': return <PaymentChecks data={data} api={api} toast={toast} reload={() => load('paychecks', true)} />;
      case 'payouts': return <Payouts data={data} api={api} toast={toast} reload={() => load('payouts', true)} />;
      case 'paylogs': return <PaymentLogs data={data} api={api} toast={toast} tick={payTick} />;
      case 'reviews': return <Reviews data={data} />;
      case 'users': return <Users data={data} mutate={mutate} />;
      case 'support': return <Support data={data} mutate={mutate} api={api} toast={toast} reload={() => load('support', true)} />;
      case 'ai': return <AiConsole data={data} api={api} toast={toast} reload={() => load('ai', true)} />;
      case 'health': return <Health data={data} />;
      case 'settings': return <Settings user={user} onUpdate={setUser} />;
      default: return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, data, ready, connected, user, payTick]);

  const isImage = String(doc?.document?.mimeType || doc?.document?.data || '').match(/^(image\/|data:image\/)/);

  return (
    <div className="shell">
      <div className="progress" aria-hidden="true"><span style={{ width: loading ? '70%' : '100%', opacity: loading ? 1 : 0 }} /></div>
      <aside className={`sidebar ${drawer ? 'open' : ''}`}>
        <div className="sidebar-head"><Logo /></div>
        <nav aria-label="Admin">
          {SECTIONS.map(([group, items]) => (
            <div className="nav-group" key={group}>
              <p>{group}</p>
              {items.map(([id, icon, label]) => (
                <button key={id} type="button" className={`nav-item ${section === id ? 'active' : ''}`} onClick={() => setSection(id)} aria-current={section === id ? 'page' : undefined}>
                  <Icon name={icon} />{label}
                  {id === 'requests' && pendingCount > 0 && <span className="nav-count">{pendingCount}</span>}
                  {id === 'support' && openTickets > 0 && <span className="nav-count">{openTickets}</span>}
                  {id === 'paychecks' && paymentChecks > 0 && <span className="nav-count">{paymentChecks}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <button type="button" className="help-card" onClick={() => setSection('support')}>
            <Icon name="help" />
            <span><b>Need help?</b><small>Support inbox</small></span>
            <Icon name="arrow_forward" />
          </button>
          <div className="operator">
            <span className="avatar">{initials(user.name)}</span>
            <span style={{ flex: 1, minWidth: 0 }}><b>{user.name}</b><small>Super Admin · {user.email}</small></span>
            <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={logout} title="Sign out" aria-label="Sign out"><Icon name="logout" /></button>
          </div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button type="button" className="btn btn-ghost btn-icon menu-btn" onClick={() => setDrawer((value) => !value)} aria-label="Menu"><Icon name="menu" /></button>
          {titleIcon && <span className="topbar-icon" aria-hidden="true"><Icon name={titleIcon} fill /></span>}
          <div><h1>{title}</h1><p>{DESCRIPTIONS[section]}</p></div>
          <span className="topbar-spacer" />
          <button type="button" className="btn btn-ghost btn-sm" translate="no" lang={language === 'ur' ? 'en' : 'ur'} onClick={() => setLanguageState(language === 'ur' ? 'en' : 'ur')} aria-label={language === 'ur' ? 'View in English' : 'اردو میں دیکھیں'}>{language === 'ur' ? 'English' : 'اردو'}</button>
          <button type="button" className="btn btn-ghost btn-icon" onClick={toggleTheme} title="Toggle theme" aria-label="Toggle theme"><Icon name={theme === 'dark' ? 'light_mode' : 'dark_mode'} /></button>
          <NotificationBell go={setSection} items={[
            ['approval', 'Registration requests', pendingCount, 'requests'],
            ['fact_check', 'Payments waiting at businesses', paymentChecks, 'paychecks'],
            ['support_agent', 'Open support tickets', openTickets, 'support'],
          ]} />
          <button type="button" className="topbar-avatar" onClick={() => setSection('settings')} title={user.name} aria-label="Security settings">{initials(user.name)}</button>
        </header>
        <div className="content" key={section}>
          {error && <p className="alert"><Icon name="error" />{error}</p>}
          {body}
        </div>
      </div>

      <Modal open={Boolean(confirmState)} onClose={() => setConfirmState(null)} title={confirmState?.title} description={confirmState?.message}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setConfirmState(null)}>Cancel</button><button type="button" className={`btn ${confirmState?.danger ? 'btn-danger' : 'btn-primary'}`} disabled={confirmState?.busy} onClick={() => { setConfirmState((current) => ({ ...current, busy: true })); confirmState.run(); }}>{confirmState?.busy ? 'Working…' : confirmState?.confirm || 'Confirm'}</button></>}>
        <p className="subtle" style={{ fontSize: 13 }}>This change is recorded in the audit history and applied to every open session immediately.</p>
      </Modal>

      <Modal open={Boolean(doc)} onClose={() => setDoc(null)} wide title={doc?.company?.name} description={doc?.document?.name || 'Business license'}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setDoc(null)}>Close</button>{doc?.company?.approvalStatus !== 'approved' && <button type="button" className="btn btn-primary" onClick={() => { const company = doc.company; setDoc(null); mutate(`/companies/${company._id}/status`, { status: 'approved', version: company.approvalVersion }, { title: `Approve ${company.name}?`, message: 'The company becomes visible to customers and its workspace opens immediately.', confirm: 'Approve' }); }}>Approve company</button>}</>}>
        {doc && (isImage ? <div className="doc-frame" style={{ display: 'grid', placeItems: 'center', padding: 12 }}><img src={doc.document.data} alt={`${doc.company.name} license`} /></div> : <iframe className="doc-frame" title="Business license" src={doc.document.data} />)}
      </Modal>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    api('/auth/me').then((result) => setUser(result.user)).catch(() => setUser(null)).finally(() => setChecking(false));
  }, []);
  if (checking) return <div className="boot"><div className="boot-stack"><LogoMark size={48} animated /><span className="loader-bar" /><span>Verifying your session</span></div></div>;
  return <ToastProvider>{user ? <Console user={user} setUser={setUser} /> : <Login onLogin={setUser} />}</ToastProvider>;
}
