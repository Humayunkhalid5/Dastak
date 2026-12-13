import { useState } from 'react';
import api from '../../../services/api';
import { usePageChrome } from '../../../hooks/usePageChrome';
import { useFeedback } from '../../../hooks/useFeedback';
import { useLiveQuery, revalidate } from '../../../hooks/useLiveQuery';
import { Alert, Field, SkeletonRows, Spinner } from '../../../components/ui';
import { personNameProblem, emailProblem, firstProblem } from '../../../utils/credentials';

const TEAM = '/team';
const ROLE_LABEL = { owner: 'Owner', manager: 'Manager', agent: 'Team member' };

function InviteForm({ canInviteManagers, seats }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ email: '', name: '', teamRole: 'agent' });
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState(null);
  const full = seats && seats.used >= seats.limit;
  const submit = async (event) => {
    event.preventDefault();
    const problem = firstProblem(emailProblem(form.email, { required: true }), form.name.trim() ? personNameProblem(form.name) : null);
    if (problem) { toast.error(problem); return; }
    setBusy(true);
    try {
      const result = await api.post(`${TEAM}/invites`, form);
      setLink(result);
      setForm({ email: '', name: '', teamRole: 'agent' });
      revalidate(TEAM);
    } catch (requestError) { toast.error(requestError.message); } finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(link.link); toast.success('Invite link copied'); } catch { toast.error('Copy failed. Select the link and copy it.'); }
  };
  return (
    <section className="card">
      <div className="card-header"><div><h2 className="card-title">Invite someone</h2><p className="text-[12.5px] text-subtle">They get an email with a link (and you can share the link on WhatsApp). Links work for 7 days.</p></div></div>
      <form onSubmit={submit} className="grid gap-3 p-5 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end sm:p-6">
        <Field label="Email"><input className="input" type="email" maxLength={254} value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required /></Field>
        <Field label="Name (optional)"><input className="input" maxLength={80} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
        <Field label="Role">
          <select className="input" value={form.teamRole} onChange={(event) => setForm({ ...form, teamRole: event.target.value })}>
            <option value="agent">Team member</option>
            {canInviteManagers && <option value="manager">Manager</option>}
          </select>
        </Field>
        <button type="submit" className="btn btn-primary" disabled={busy || full}>{busy && <Spinner />}Send invite</button>
      </form>
      {full && <p className="px-5 pb-5 text-[13px] text-warning-fg sm:px-6">All {seats.limit} seats on the {seats.plan} plan are in use. Deactivate someone or upgrade your plan.</p>}
      {link && (
        <div className="mx-5 mb-5 grid gap-2 rounded-lg border border-line p-3 sm:mx-6">
          <p className="text-[13px]">{link.emailed ? `Invite emailed to ${link.invite.email}.` : 'Email is not set up on this server, so share this link yourself.'} The link is shown only once.</p>
          <div className="flex gap-2"><input className="input flex-1 font-mono text-[12px]" readOnly value={link.link} onFocus={(event) => event.target.select()} /><button type="button" className="btn btn-secondary btn-sm" onClick={copy}>Copy</button></div>
        </div>
      )}
    </section>
  );
}

export default function CompanyTeam() {
  usePageChrome({ title: 'Team', subtitle: 'Invite staff, set roles and see who is on duty.' });
  const { data, loading, error } = useLiveQuery(TEAM);
  const { confirm, toast } = useFeedback();
  if (loading && !data) return <div className="card"><SkeletonRows rows={5} /></div>;
  if (error && !data) return <Alert>{error.message}</Alert>;
  const me = data.me;
  const canManage = me.teamRole === 'owner' || me.teamRole === 'manager';
  const update = async (member, body, question) => {
    if (question && !(await confirm(question))) return;
    try { await api.patch(`${TEAM}/members/${member._id}`, body); revalidate(TEAM); } catch (requestError) { toast.error(requestError.message); }
  };
  const myDuty = async (onDuty) => {
    try { await api.patch(`${TEAM}/me/duty`, { onDuty }); revalidate(TEAM); toast.success(onDuty ? 'You are on duty' : 'You are off duty. The assistant will not count you as online.'); } catch (requestError) { toast.error(requestError.message); }
  };
  const revoke = async (invite) => {
    try { await api.del(`${TEAM}/invites/${invite._id}`); revalidate(TEAM); } catch (requestError) { toast.error(requestError.message); }
  };
  const mine = data.members.find((member) => String(member._id) === String(me._id));

  return (
    <div className="mx-auto grid max-w-4xl gap-5">
      <section className="card flex flex-wrap items-center justify-between gap-3 p-5 sm:p-6">
        <div>
          <p className="text-[12px] text-subtle">Seats</p>
          <p className="mt-1 text-xl font-semibold">{data.seats.used} / {data.seats.limit} <span className="text-[13px] font-normal text-subtle">on the {data.seats.plan} plan</span></p>
        </div>
        {mine && (
          <label className="flex items-center gap-2 text-[13.5px]">
            <input type="checkbox" checked={mine.onDuty} onChange={(event) => myDuty(event.target.checked)} />
            I am on duty
          </label>
        )}
      </section>

      {canManage && <InviteForm canInviteManagers={me.teamRole === 'owner'} seats={data.seats} />}

      <section className="card">
        <div className="card-header"><div><h2 className="card-title">Members</h2><p className="text-[12.5px] text-subtle">Managers can change settings and invite team members. Team members answer chats and handle jobs.</p></div></div>
        <ul className="divide-y divide-line">
          {data.members.map((member) => (
            <li key={member._id} className="flex flex-wrap items-center gap-3 px-5 py-3 sm:px-6">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{member.name} {String(member._id) === String(me._id) && <span className="text-[12px] text-subtle">(you)</span>}</p>
                <p className="truncate text-[12.5px] text-subtle">{member.email} · {ROLE_LABEL[member.teamRole]} · {member.status !== 'active' ? 'deactivated' : member.onDuty ? 'on duty' : 'off duty'} · {member.openChats} open chats</p>
              </div>
              {canManage && member.teamRole !== 'owner' && (
                <div className="flex gap-2">
                  {me.teamRole === 'owner' && member.status === 'active' && (
                    <select className="input h-8 py-0 text-[13px]" value={member.teamRole} onChange={(event) => update(member, { teamRole: event.target.value })} aria-label={`Role for ${member.name}`}>
                      <option value="agent">Team member</option>
                      <option value="manager">Manager</option>
                    </select>
                  )}
                  {member.status === 'active'
                    ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => update(member, { active: false }, { title: `Deactivate ${member.name}?`, message: 'They are signed out everywhere and their chats are unassigned. You can reactivate them later.', confirmLabel: 'Deactivate', tone: 'danger' })}>Deactivate</button>
                    : <button type="button" className="btn btn-secondary btn-sm" onClick={() => update(member, { active: true })}>Reactivate</button>}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      {data.invites.length > 0 && (
        <section className="card">
          <div className="card-header"><div><h2 className="card-title">Pending invites</h2></div></div>
          <ul className="divide-y divide-line">
            {data.invites.map((invite) => (
              <li key={invite._id} className="flex items-center gap-3 px-5 py-3 sm:px-6">
                <div className="min-w-0 flex-1"><p className="font-medium">{invite.email}</p><p className="text-[12.5px] text-subtle">{ROLE_LABEL[invite.teamRole]} · expires {new Date(invite.expiresAt).toLocaleDateString('en-PK')}</p></div>
                {canManage && <button type="button" className="btn btn-ghost btn-sm" onClick={() => revoke(invite)}>Cancel invite</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
