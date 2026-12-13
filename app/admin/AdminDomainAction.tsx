'use client';
type ServerAction=(formData:FormData)=>void|Promise<void>;
export function AdminDomainAction({action,id,domain,blocked}:{action:ServerAction;id:string;domain:string;blocked:boolean}){
  const nextBlocked=!blocked;
  return <form action={action} onSubmit={(event)=>{const verb=nextBlocked?'Block':'Unblock';const reason=window.prompt(`${verb} ${domain}. Enter an audit reason (5–500 characters):`);if(reason===null||reason.trim().length<5||reason.trim().length>500){event.preventDefault();return;}if(!window.confirm(`${verb} this domain request? This changes the VENDORA registry only; it does not change DNS or domain routing.`)){event.preventDefault();return;}const field=event.currentTarget.elements.namedItem('reason');if(field instanceof HTMLInputElement)field.value=reason.trim();}}><input type="hidden" name="domain_id" value={id}/><input type="hidden" name="blocked" value={String(nextBlocked)}/><input type="hidden" name="reason"/><button className={nextBlocked?'admin-row-danger':'admin-row-restore'} type="submit">{nextBlocked?'Block request':'Unblock'}</button></form>;
}
