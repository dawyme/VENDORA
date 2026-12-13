'use client';
export function DomainChallengeCopy({domain,token}:{domain:string;token:string}){
  const challenge=`_vendora-verification.${domain} TXT vendora-domain-verification=${token}`;
  return <button type="button" className="domain-copy-button" onClick={async(event)=>{const button=event.currentTarget;try{await navigator.clipboard.writeText(challenge);button.textContent='Copied';}catch{button.textContent='Copy unavailable';}}}>Copy TXT instructions</button>;
}
export function DomainRemoveControl({action,id,domain}:{action:(formData:FormData)=>void|Promise<void>;id:string;domain:string}){
  return <form action={action} onSubmit={(event)=>{const reason=window.prompt(`Remove ${domain}. Enter the audit reason (5–500 characters):`);if(reason===null||reason.trim().length<5||reason.trim().length>500){event.preventDefault();return;}if(!window.confirm(`Remove the ${domain} request?`)){event.preventDefault();return;}const field=event.currentTarget.elements.namedItem('reason');if(field instanceof HTMLInputElement)field.value=reason.trim();}}><input type="hidden" name="domain_id" value={id}/><input type="hidden" name="reason"/><button className="domain-remove-button" type="submit">Remove</button></form>;
}
