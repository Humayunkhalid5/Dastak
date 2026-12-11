import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../../hooks/useAuth';
import { ROUTES } from '../../../constants';
import AuthShell from '../../../components/public/AuthShell';
import SocialSignIn from '../../../components/public/SocialSignIn';
import { Alert, Spinner } from '../../../components/ui';
import { useTranslation } from 'react-i18next';
import { signupPasswordProblem, normalizeEmail, personNameProblem, phoneProblem, SIGNUP_PASSWORD_MIN } from '../../../utils/credentials';

function Register() {
  const navigate = useNavigate();
  const { register, error } = useAuth();
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', password: '', address: '' });
  const { t } = useTranslation();
  const [showPassword, setShowPassword] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');
  const passwordHint = form.password ? signupPasswordProblem(form.password) : null;
  // Name and phone problems show under the field once the customer leaves it.
  const [touched, setTouched] = useState({});
  const leave = (key) => () => setTouched((current) => ({ ...current, [key]: true }));
  const nameHint = touched.fullName && form.fullName ? personNameProblem(form.fullName, 'Full name') : null;
  const phoneHint = touched.phone && form.phone ? phoneProblem(form.phone, { required: true }) : null;
  const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

  const handleSubmit = async (event) => {
    event.preventDefault();
    // Same rules as the server, checked here first so the problem shows right away.
    const problem = personNameProblem(form.fullName, 'Full name') || (normalizeEmail(form.email) ? null : 'Enter a valid email address, like name@example.com')
      || phoneProblem(form.phone, { required: true }) || signupPasswordProblem(form.password)
      || (form.address.trim().length < 5 ? 'Enter your service address' : null);
    setLocalError(problem || '');
    if (problem) return;
    setSubmitting(true);
    try {
      const nextUser = await register({ name: form.fullName, email: form.email, phone: form.phone, address: form.address, password: form.password, role: 'customer' });
      if (nextUser) navigate(ROUTES.companies, { replace: true });
    } catch {
      // The auth context exposes the API error below.
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell title={t('register.title')} subtitle={t('register.subtitle')}>
      <div className="mb-6 grid grid-cols-2 gap-1 rounded-xl bg-sunken p-1" role="tablist" aria-label="Account type">
        <button type="button" role="tab" aria-selected="true" className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-surface text-[13.5px] font-semibold text-ink shadow-xs">
          <span className="material-symbols-outlined text-[18px]">person</span>{t('register.customer')}
        </button>
        <Link to="/company/register" role="tab" aria-selected="false" className="inline-flex h-9 items-center justify-center gap-2 rounded-lg text-[13.5px] font-medium text-muted hover:text-ink">
          <span className="material-symbols-outlined text-[18px]">domain</span>{t('register.company')}
        </Link>
      </div>

      <form onSubmit={handleSubmit} className="grid gap-4">
        <label className="field">
          <span className="label">{t('register.fullName')}</span>
          <input className="input" autoComplete="name" required maxLength={80} placeholder="Ali Shahzad" aria-invalid={Boolean(nameHint)} value={form.fullName} onChange={update('fullName')} onBlur={leave('fullName')} />
          <span className={nameHint ? 'hint text-danger-fg' : 'hint'}>{nameHint || 'Letters and spaces only'}</span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="field">
            <span className="label">{t('register.email')}</span>
            <input className="input" type="email" autoComplete="email" required maxLength={254} placeholder="you@example.com" value={form.email} onChange={update('email')} />
          </label>
          <label className="field">
            <span className="label">{t('register.phone')}</span>
            <input className="input" type="tel" inputMode="numeric" autoComplete="tel" required maxLength={11} pattern="0[0-9]{10}" placeholder="03001234567" aria-invalid={Boolean(phoneHint)} value={form.phone} onBlur={leave('phone')} onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value.replace(/\D/g, '').slice(0, 11) }))} />
            <span className={phoneHint ? 'hint text-danger-fg' : 'hint'}>{phoneHint || '11 digits, numbers only'}</span>
          </label>
        </div>
        <label className="field">
          <span className="label">{t('register.password')}</span>
          <span className="relative">
            <input className="input pr-11" type={showPassword ? 'text' : 'password'} autoComplete="new-password" required minLength={SIGNUP_PASSWORD_MIN} maxLength={128} placeholder={`At least ${SIGNUP_PASSWORD_MIN} characters`} aria-invalid={Boolean(passwordHint)} aria-describedby="password-rules" value={form.password} onChange={update('password')} />
            <button type="button" onClick={() => setShowPassword((value) => !value)} className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-subtle hover:bg-sunken hover:text-ink" aria-label={showPassword ? 'Hide password' : 'Show password'}>
              <span className="material-symbols-outlined text-[19px]">{showPassword ? 'visibility_off' : 'visibility'}</span>
            </button>
          </span>
          <span id="password-rules" className={passwordHint ? 'hint text-danger-fg' : 'hint'}>{passwordHint || t('register.passwordHint', { min: SIGNUP_PASSWORD_MIN })}</span>
        </label>
        <label className="field">
          <span className="label">{t('register.address')}</span>
          <textarea className="textarea min-h-[76px] resize-none" required rows={2} placeholder="House, street, area, city" value={form.address} onChange={update('address')} />
          <span className="hint">{t('register.addressHint')}</span>
        </label>

        <label className="flex cursor-pointer items-start gap-3 rounded-xl p-1 text-[13.5px] text-muted">
          <input type="checkbox" className="checkbox mt-0.5" required checked={acceptedTerms} onChange={(event) => setAcceptedTerms(event.target.checked)} />
          <span>{t('register.agree')}</span>
        </label>

        <Alert>{localError || error}</Alert>

        <button type="submit" disabled={submitting || !acceptedTerms} className="btn btn-primary btn-lg w-full">
          {submitting ? <><Spinner /> {t('register.submit')}</> : t('register.submit')}
        </button>
      </form>
      <SocialSignIn label="or sign up with" />

      <p className="mt-8 text-[14px] text-muted">{t('register.haveAccount')} <Link to={ROUTES.login} className="link">{t('nav.signIn')}</Link></p>
    </AuthShell>
  );
}

export default Register;
