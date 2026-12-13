import { useState } from 'react';
import { changedPhoneProblem, normalizePhoneInput } from '../../utils/credentials';

/**
 * The one phone input for every form: digits only, 11 at most, and the same
 * rule the server applies (03001234567). Pasted "+92 300 1234567" becomes
 * 03001234567. `original` is the number already saved, which may be in an old
 * format and is accepted unchanged, as on the server.
 */
export default function PhoneField({ label = 'Phone', value, onChange, original, required = false, className = 'field', hint = '11 digits, numbers only, like 03001234567', id }) {
  const [touched, setTouched] = useState(false);
  const problem = touched ? changedPhoneProblem(value || '', original, { required }) : null;
  const legacy = !problem && value && value === original && changedPhoneProblem(value, undefined);
  return (
    <label className={className}>
      <span className="label">{label}{!required && <span className="font-normal text-subtle"> (optional)</span>}</span>
      <input
        id={id}
        className="input"
        type="tel"
        inputMode="numeric"
        autoComplete="tel"
        maxLength={value === original && value?.length > 11 ? undefined : 11}
        placeholder="03001234567"
        required={required}
        aria-invalid={Boolean(problem)}
        value={value || ''}
        onBlur={() => setTouched(true)}
        onChange={(event) => onChange(normalizePhoneInput(event.target.value))}
      />
      <span className={problem ? 'hint text-danger-fg' : 'hint'}>{problem || (legacy ? 'Saved in an old format. Retype it as 11 digits, like 03001234567.' : hint)}</span>
    </label>
  );
}
