'use client';
import { useState } from 'react';

type ServerAction = (formData: FormData) => void | Promise<void>;
export function AdminStatusAction({ action, fieldName, entityId, currentStatus, entityLabel, disabled = false }: { action: ServerAction; fieldName: string; entityId: string; currentStatus: string; entityLabel: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const nextStatus = currentStatus === 'suspended' ? 'active' : 'suspended';
  const suspending = nextStatus === 'suspended';
  const dialogId = `admin-status-dialog-${entityId}`;
  return <>
    <button className={suspending ? 'admin-row-danger' : 'admin-row-restore'} type="button" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-controls={dialogId} onClick={() => setOpen(true)}>{suspending ? 'Suspend' : 'Reactivate'}</button>
    {open && <div className="admin-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section className="admin-dialog" id={dialogId} role="dialog" aria-modal="true" aria-labelledby={`${dialogId}-title`} aria-describedby={`${dialogId}-description`}>
        <span className={`admin-dialog-icon ${suspending ? 'warning' : 'success'}`}>{suspending ? '!' : '✓'}</span>
        <span className="admin-eyebrow">ACCESS CONTROL</span>
        <h2 id={`${dialogId}-title`}>{suspending ? 'Suspend access?' : 'Restore access?'}</h2>
        <p id={`${dialogId}-description`}>{entityLabel} will be {suspending ? 'blocked from VENDORA authorization and tenant data' : 'returned to active status'}. This action is recorded in the platform audit log.</p>
        <form action={action} className="admin-dialog-form"><input type="hidden" name={fieldName} value={entityId}/><input type="hidden" name="status" value={nextStatus}/><label>Reason for this change<textarea name="reason" required minLength={5} maxLength={500} rows={3} placeholder="Provide an audit reason (5–500 characters)."/></label><div className="admin-dialog-actions"><button type="button" className="admin-dialog-cancel" onClick={() => setOpen(false)}>Cancel</button><button className={suspending ? 'admin-dialog-danger' : 'admin-dialog-confirm'} type="submit">{suspending ? 'Suspend access' : 'Reactivate access'}</button></div></form>
      </section>
    </div>}
  </>;
}

export function PlatformRoleAction({ action, userId, currentRole }: { action: ServerAction; userId: string; currentRole: string | null }) {
  const [open, setOpen] = useState(false);
  const granting = !currentRole;
  const dialogId = `admin-role-dialog-${userId}`;
  return <>
    <button className={currentRole ? 'admin-row-danger' : 'admin-row-restore'} type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls={dialogId} onClick={() => setOpen(true)}>{currentRole ? 'Remove access' : 'Grant admin'}</button>
    {open && <div className="admin-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section className="admin-dialog" id={dialogId} role="dialog" aria-modal="true" aria-labelledby={`${dialogId}-title`} aria-describedby={`${dialogId}-description`}>
        <span className={`admin-dialog-icon ${granting ? 'warning' : 'success'}`}>{granting ? '◈' : '!'}</span>
        <span className="admin-eyebrow">PLATFORM PRIVILEGE</span>
        <h2 id={`${dialogId}-title`}>{granting ? 'Grant platform access?' : 'Remove platform access?'}</h2>
        <p id={`${dialogId}-description`}>{granting ? 'This verified account will receive PLATFORM_ADMIN permissions. SUPER_ADMIN remains reserved for the designated owner.' : `This account will lose ${currentRole} platform permissions.`} This change is audited.</p>
        <form action={action} className="admin-dialog-form"><input type="hidden" name="user_id" value={userId}/><input type="hidden" name="role" value={granting ? 'PLATFORM_ADMIN' : ''}/><div className="admin-dialog-actions"><button type="button" className="admin-dialog-cancel" onClick={() => setOpen(false)}>Cancel</button><button className={granting ? 'admin-dialog-confirm' : 'admin-dialog-danger'} type="submit">{granting ? 'Grant PLATFORM_ADMIN' : 'Remove access'}</button></div></form>
      </section>
    </div>}
  </>;
}
