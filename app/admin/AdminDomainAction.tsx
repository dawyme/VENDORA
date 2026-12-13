'use client';
import { useState } from 'react';
type ServerAction=(formData:FormData)=>void|Promise<void>;
export function AdminDomainAction({action,id,domain,blocked}:{action:ServerAction;id:string;domain:string;blocked:boolean}){
  const[open,setOpen]=useState(false);const nextBlocked=!blocked;const dialogId=`admin-domain-dialog-${id}`;
  return <>
    <button className={nextBlocked?'admin-row-danger':'admin-row-restore'} type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls={dialogId} onClick={()=>setOpen(true)}>{nextBlocked?'Block request':'Unblock'}</button>
    {open&&<div className="admin-dialog-backdrop" onMouseDown={(event)=>{if(event.target===event.currentTarget)setOpen(false);}}>
      <section className="admin-dialog" id={dialogId} role="dialog" aria-modal="true" aria-labelledby={`${dialogId}-title`} aria-describedby={`${dialogId}-description`}>
        <span className={`admin-dialog-icon ${nextBlocked?'warning':'success'}`}>{nextBlocked?'!':'✓'}</span><span className="admin-eyebrow">DOMAIN REGISTRY</span><h2 id={`${dialogId}-title`}>{nextBlocked?'Block this request?':'Restore this request?'}</h2>
        <p id={`${dialogId}-description`}>{domain} will be {nextBlocked?'blocked in the VENDORA domain request registry':'unblocked in the VENDORA domain request registry'}. This does not change DNS, routing, registration or SSL. The action is audited.</p>
        <form action={action} className="admin-dialog-form"><input type="hidden" name="domain_id" value={id}/><input type="hidden" name="blocked" value={String(nextBlocked)}/><label>Audit reason<textarea name="reason" required minLength={5} maxLength={500} rows={3} placeholder="Provide a reason (5–500 characters)."/></label><div className="admin-dialog-actions"><button type="button" className="admin-dialog-cancel" onClick={()=>setOpen(false)}>Cancel</button><button className={nextBlocked?'admin-dialog-danger':'admin-dialog-confirm'} type="submit">{nextBlocked?'Block request':'Unblock request'}</button></div></form>
      </section>
    </div>}
  </>;
}
