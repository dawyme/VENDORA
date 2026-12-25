-- Phase 5 curation: publish one built-in theme per layout family.
-- Nothing is deleted; platform admins can republish any hidden theme.
update public.theme_registry set status = 'unpublished', updated_at = now()
where status = 'published' and theme_id not in ('couture-atelier','street-form','pantry-piece','gilded-hour','little-lark','circuit-retail','court-classic','nordic-nest','gallery-goods','glow-lab','general-store','arctic-repair');

update public.theme_versions v set status = 'unpublished'
from public.theme_registry r
where r.theme_id = v.theme_id and r.status = 'unpublished' and v.status = 'published';
