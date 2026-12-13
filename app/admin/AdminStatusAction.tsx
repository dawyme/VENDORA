'use client';

type ServerAction = (formData: FormData) => void | Promise<void>;
export function AdminStatusAction({ action, fieldName, entityId, currentStatus, entityLabel, disabled = false }: { action: ServerAction; fieldName: string; entityId: string; currentStatus: string; entityLabel: string; disabled?: boolean }) {
  const nextStatus = currentStatus === 'suspended' ? 'active' : 'suspended';
  return <form action={action} onSubmit={(event) => {
    const reason = window.prompt(`${nextStatus === 'suspended' ? 'Suspend' : 'Reactivate'} ${entityLabel}. Enter an audit reason (5–500 characters):`);
    if (reason === null || reason.trim().length < 5 || reason.trim().length > 500) { event.preventDefault(); return; }
    if (!window.confirm(`${nextStatus === 'suspended' ? 'Suspend' : 'Reactivate'} ${entityLabel}? This change will be recorded in the platform audit log.`)) { event.preventDefault(); return; }
    const hidden = event.currentTarget.elements.namedItem('reason');
    if (hidden instanceof HTMLInputElement) hidden.value = reason.trim();
  }}><input type="hidden" name={fieldName} value={entityId}/><input type="hidden" name="status" value={nextStatus}/><input type="hidden" name="reason"/><button className={nextStatus === 'suspended' ? 'admin-row-danger' : 'admin-row-restore'} type="submit" disabled={disabled}>{nextStatus === 'suspended' ? 'Suspend' : 'Reactivate'}</button></form>;
}

export function PlatformRoleAction({ action, userId, currentRole }: { action: ServerAction; userId: string; currentRole: string | null }) {
  const role = currentRole ? '' : 'PLATFORM_ADMIN';
  return <form action={action} onSubmit={(event) => {
    if (!window.confirm(currentRole ? `Remove ${currentRole} platform access? This is an audited privilege change.` : 'Grant PLATFORM_ADMIN access to this verified account? This is an audited privilege change.')) event.preventDefault();
  }}><input type="hidden" name="user_id" value={userId}/><input type="hidden" name="role" value={role}/><button className={currentRole ? 'admin-row-danger' : 'admin-row-restore'} type="submit">{currentRole ? 'Remove access' : 'Grant admin'}</button></form>;
}
