-- Store all post photos while retaining image_url as the legacy first-photo field.
alter table public.posts
  add column if not exists image_urls text[] not null default '{}'::text[];

update public.posts
set image_urls = array[image_url]
where image_url is not null
  and coalesce(cardinality(image_urls), 0) = 0;
