-- Each product points to its illustration in the storefront folder.
alter table public.products add column image_url text;
update public.products set image_url = 'images/products/' || slug || '.svg';
alter table public.products alter column image_url set not null;
