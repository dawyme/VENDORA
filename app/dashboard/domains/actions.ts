'use server';
import { domainToASCII } from 'node:url';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireMerchant } from '@/lib/merchant';
const value=(form:FormData,key:string)=>String(form.get(key)??'').trim();
function fail(message:string):never{redirect(`/dashboard/domains?message=${encodeURIComponent(message)}`);}
export async function requestDomain(form:FormData){
  const{client,role}=await requireMerchant();
  if(role!=='owner'&&role!=='admin')fail('Only a workspace owner or admin can request a domain.');
  const input=value(form,'domain').replace(/\.$/,'');const domain=domainToASCII(input).toLowerCase();
  if(!domain||domain.length>253||domain.split('.').length<2)fail('Enter a valid fully qualified domain name.');
  const{error}=await client.rpc('merchant_request_domain',{p_domain:domain});
  if(error)fail(error.code==='23505'?'This domain is already registered on VENDORA.':'The domain request could not be saved. Check the name and try again.');
  revalidatePath('/dashboard/domains');
  redirect('/dashboard/domains?message=Domain+request+created.+DNS+verification+is+not+yet+available.');
}
export async function removeDomain(form:FormData){
  const{client,role}=await requireMerchant();
  if(role!=='owner'&&role!=='admin')fail('Only a workspace owner or admin can remove a domain request.');
  const id=value(form,'domain_id');const reason=value(form,'reason');
  if(!id||reason.length<5||reason.length>500)fail('Choose a domain and provide a reason of 5–500 characters.');
  const{error}=await client.rpc('merchant_remove_domain',{p_domain_id:id,p_reason:reason});
  if(error)fail('The domain request was not removed. Check your workspace role and try again.');
  revalidatePath('/dashboard/domains');redirect('/dashboard/domains?message=Domain+request+removed.');
}
