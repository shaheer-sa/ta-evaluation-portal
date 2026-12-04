-- query attachments: students can add photos or PDFs when they raise a query.
-- files go in a private storage bucket. only the server (service role) reads or
-- writes the bucket; the student and the ta see files through short-lived
-- signed links. file_url holds the file's path in the bucket.

alter table public.query_attachments
  add column if not exists mime_type text,
  add column if not exists size_bytes integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'query_attachments_mime_type_check') then
    alter table public.query_attachments
      add constraint query_attachments_mime_type_check
      check (mime_type is null or mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'query_attachments_size_check') then
    alter table public.query_attachments
      add constraint query_attachments_size_check check (size_bytes is null or (size_bytes > 0 and size_bytes <= 4194304));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'query_attachments_file_name_check') then
    alter table public.query_attachments
      add constraint query_attachments_file_name_check check (file_name is null or char_length(file_name) <= 120);
  end if;
end $$;

create index if not exists idx_query_attachments_query on public.query_attachments (query_id);

-- private bucket, 4 MB per file, photos and PDFs only
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('query-attachments', 'query-attachments', false, 4194304, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;
