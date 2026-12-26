'use client';

import { useState, useTransition, type FormEvent } from 'react';
import {
  createTeamInvitationAction,
  revokeTeamInvitationAction,
  revokeTeamMemberAction,
  updateTeamMemberRoleAction,
  type BusinessActionResult,
} from '../business-actions';

export type TeamMember = { user_id: string; email: string; display_name: string; role: 'owner' | 'admin' | 'staff'; created_at: string; is_caller: boolean };
export type TeamInvitation = { id: string; email: string; role: string; status: string; expires_at: string; created_at: string };
type Props = { members: TeamMember[]; invitations: TeamInvitation[]; canManage: boolean };

export function TeamManager({ members, invitations, canManage }: Props) {
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<BusinessActionResult | null>(null);
  const [inviteLink, setInviteLink] = useState('');

  const run = (form: FormData, action: (data: FormData) => Promise<BusinessActionResult>) => {
    setFeedback(null); setInviteLink('');
    startTransition(async () => {
      try {
        const result = await action(form);
        setFeedback(result);
        if (result.invitationUrl) setInviteLink(new URL(result.invitationUrl, window.location.origin).toString());
      } catch {
        setFeedback({ ok: false, message: 'The request could not be completed. Please try again.' });
      }
    });
  };
  const submit = (event: FormEvent<HTMLFormElement>, action: (data: FormData) => Promise<BusinessActionResult>) => {
    event.preventDefault();
    if (!pending) run(new FormData(event.currentTarget), action);
  };

  return <div className="workspace-team-manager">
    {feedback && <div className={`status-toast ${feedback.ok ? 'success-toast' : ''}`} role="status"><span>{feedback.ok ? '✓' : '!'}</span>{feedback.message}</div>}
    {inviteLink && <div className="workspace-invite-link" role="status"><strong>One-time invitation link</strong><p>Copy and send this link to the invited person. It expires automatically and is not stored in the dashboard.</p><div><input aria-label="One-time invitation link" readOnly value={inviteLink} onFocus={(event) => event.currentTarget.select()} /><button className="button-secondary" type="button" onClick={async () => { try { await navigator.clipboard.writeText(inviteLink); } catch { /* the link remains selectable */ } }}>Copy link</button></div></div>}
    {canManage && <section className="surface-card commerce-panel workspace-create-panel"><div className="surface-heading"><div><span className="eyebrow-label">INVITE A TEAM MEMBER</span><h2>Add secure workspace access</h2></div><span className="quiet-badge">VERIFIED EMAIL REQUIRED</span></div><form className="phase4-form-grid workspace-form-grid" onSubmit={(event) => submit(event, createTeamInvitationAction)}>
      <label>Email address<input name="email" type="email" required maxLength={254} autoComplete="off" placeholder="teammate@example.com" /></label>
      <label>Role<select name="role" defaultValue="staff"><option value="staff">Staff · view and fulfill</option><option value="admin">Admin · manage workspace</option></select></label>
      <label>Expires after (days)<input name="expires_days" type="number" min={1} max={30} defaultValue={7} required /></label>
      <button className="button-primary" type="submit" disabled={pending}>{pending ? 'Creating…' : 'Create one-time invitation'} <span>↗</span></button>
    </form><p className="permission-note">Staff can view catalog and order operations. Admins can manage workspace content and team settings. The last owner cannot be removed.</p></section>}

    <section className="surface-card commerce-panel"><div className="surface-heading"><div><span className="eyebrow-label">WORKSPACE MEMBERS</span><h2>People with access</h2></div><span className="quiet-badge">{members.length} MEMBERS</span></div><div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>MEMBER</th><th>ROLE</th><th>JOINED</th>{canManage && <th>ACTIONS</th>}</tr></thead><tbody>{members.map((member) => <tr key={member.user_id}><td><strong>{member.display_name}</strong><small>{member.email}{member.is_caller ? ' · you' : ''}</small></td><td>{canManage ? <form className="phase4-inline-form" onSubmit={(event) => submit(event, updateTeamMemberRoleAction)}><input type="hidden" name="user_id" value={member.user_id} /><select name="role" defaultValue={member.role} aria-label={`Role for ${member.email}`}><option value="owner">Owner</option><option value="admin">Admin</option><option value="staff">Staff</option></select><button className="button-secondary" type="submit" disabled={pending}>Save role</button></form> : <span className="phase4-tag">{member.role}</span>}</td><td>{new Date(member.created_at).toLocaleDateString()}</td>{canManage && <td>{!member.is_caller && <form onSubmit={(event) => submit(event, revokeTeamMemberAction)}><input type="hidden" name="user_id" value={member.user_id} /><button className="button-outline-danger" type="submit" disabled={pending}>Remove</button></form>}</td>}</tr>)}</tbody></table></div></section>

    <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">INVITATION HISTORY</span><h2>Pending and previous invitations</h2></div><span className="quiet-badge">TOKEN DIGESTS ONLY</span></div>{invitations.length === 0 ? <p className="phase4-empty">No invitations yet. Create one above when you are ready to add a teammate.</p> : <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>EMAIL</th><th>ROLE</th><th>STATUS</th><th>EXPIRES</th>{canManage && <th>ACTION</th>}</tr></thead><tbody>{invitations.map((invitation) => <tr key={invitation.id}><td><strong>{invitation.email}</strong></td><td>{invitation.role}</td><td><span className={`phase4-tag ${invitation.status === 'accepted' ? 'succeeded' : invitation.status === 'pending' ? 'pending' : 'neutral'}`}>{invitation.status}</span></td><td>{new Date(invitation.expires_at).toLocaleString()}</td>{canManage && <td>{invitation.status === 'pending' && <form onSubmit={(event) => submit(event, revokeTeamInvitationAction)}><input type="hidden" name="invitation_id" value={invitation.id} /><button className="button-outline-danger" type="submit" disabled={pending}>Revoke</button></form>}</td>}</tr>)}</tbody></table></div>}</section>
  </div>;
}
