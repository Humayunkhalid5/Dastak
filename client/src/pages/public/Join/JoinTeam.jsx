import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import api, { saveSessionToken } from '../../../services/api';
import AuthShell from '../../../components/public/AuthShell';
import { Alert, Field, Spinner } from '../../../components/ui';
import { passwordProblem, personNameProblem, PASSWORD_MIN } from '../../../utils/credentials';

// Accept a company team invite (Phase 5.6): set a name and password, then
// open the company workspace.
export default function JoinTeam() {
  const { token } = useParams();
  const [invite, setInvite] = useState(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get(`/team/invites/${token}/public`, { noCache: true })
      .then((result) => { setInvite(result.invite); setName(result.invite.name || ''); })
      .catch((requestError) => setError(requestError.message));
  }, [token]);

  const submit = async (event) => {
    event.preventDefault();
    const problem = personNameProblem(name, 'Your name') || passwordProblem(password, { email: invite?.email, name });
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    try {
      const result = await api.post(`/team/invites/${token}/accept`, { name, password });
      saveSessionToken('company', result.token);
      window.location.assign('/company/dashboard');
    } catch (requestError) { setError(requestError.message); setBusy(false); }
  };

  return (
    <AuthShell title={invite ? `Join ${invite.companyName}` : 'Join a team'} subtitle={invite ? `You were invited as ${invite.teamRole === 'manager' ? 'a manager' : 'a team member'}. Set your name and password to start.` : 'Checking your invite link…'}>
      {error && <Alert>{error}</Alert>}
      {invite ? (
        <form onSubmit={submit} className="mt-4 grid gap-4">
          <Field label="Email"><input className="input" value={invite.email} disabled /></Field>
          <Field label="Your name"><input className="input" value={name} onChange={(event) => setName(event.target.value)} required minLength={2} maxLength={80} autoComplete="name" /></Field>
          <Field label="Password" hint={`At least ${PASSWORD_MIN} characters: mix letters with a number or symbol, or use a passphrase of 16+ characters. Common or leaked passwords, your name and email are not allowed.`}><input className="input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={PASSWORD_MIN} maxLength={128} autoComplete="new-password" /></Field>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy && <Spinner />}Join team</button>
        </form>
      ) : !error && <div className="mt-6"><Spinner /></div>}
    </AuthShell>
  );
}
