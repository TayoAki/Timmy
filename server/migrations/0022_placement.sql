-- What a person said belongs where (projects/belong.ts), which wins over what Timmy works out from the mail:
--   kind 'company': subject 'person:<email>', target 'org:<domain>' (the company they are at) or null (none, e.g. a
--                   freelancer writing from a company's address);
--   kind 'project': subject 'item:<item id>' (a file or a meeting), target a project id, or null (in no project).
-- Detecting projects, filing new mail, linking new files and the map all follow these. Only plain values are kept.

create table placement (
  workspace_id text not null references workspace(id) on delete cascade,
  subject text not null,
  kind text not null check (kind in ('company', 'project')),
  target text,
  set_by text not null,
  set_at timestamptz not null default now(),
  primary key (workspace_id, subject, kind)
);

alter table placement enable row level security;
alter table placement force row level security;
create policy ws_isolation on placement using (workspace_id = app_workspace()) with check (workspace_id = app_workspace());
grant select, insert, update, delete on placement to timmy_app;
