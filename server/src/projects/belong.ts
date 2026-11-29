/**
 * What belongs to what, as the person says. Timmy works out a lot on its own: a person's company from their address,
 * a file's project from its owner and name, a project's people from its mail. The person can put any of it right, and
 * what they say wins from then on:
 *   - a file or a meeting goes in a project, or in none (placement, kind 'project');
 *   - a person is at a company, or at none (placement, kind 'company'): their mail then counts as that company's when
 *     projects are found, when new mail is filed, and on the map;
 *   - a person or a company belongs to a project (project_key): their new mail is filed there, and their mail that is
 *     in no project yet is filed now; or they are taken out of it;
 *   - one project is merged into another (src/state/projects-merge.ts for what the screens show; here, the files,
 *     meetings and people the server keeps for each project).
 * Everything stays inside Timmy: nothing is written to a mailbox, a calendar or a Drive.
 */
import { withWorkspace, type Tx } from '../db/pool';
import { audit } from '../gateway/gateway';
import { reduce, type Ctx } from '../state/engine';
import { mutate, readState } from '../state/mutate';
import { mergeProjects, mergedText } from '../../../src/state/projects-merge';
import { sortIntoProjects } from './apply';
import { companyOverrides, partyKey } from './parties';

export { companyOverrides, partyKey, placedItems } from './parties';

export type Result<T = Record<string, never>> = ({ ok: true } & T) | { ok: false; status: number; error: string };

const EMAIL = /^[^\s@,;<>"']{1,100}@[a-z0-9.-]{1,200}\.[a-z]{2,}$/i;
const DOMAIN = /^(?=.{3,200}$)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const ID = /^[\w-]{1,100}$/;

/* ───────────── Changing it ───────────── */

async function activeProject(workspaceId: string, id: string | null): Promise<string | null | false> {
  if (id === null) return null;
  if (typeof id !== 'string' || !ID.test(id)) return false;
  const { state } = await readState(workspaceId);
  return state.ws.projects[id]?.status === 'active' ? id : false;
}

/** A file or a meeting, in a project or in none. Timmy's own linking leaves it where the person put it. */
export async function placeItem(ctx: Ctx, itemId: unknown, projectId: unknown): Promise<Result<{ project: string | null }>> {
  if (!ctx.rules.work) return { ok: false, status: 403, error: 'Your role can’t make changes in this workspace.' };
  if (typeof itemId !== 'string' || !ID.test(itemId)) return { ok: false, status: 400, error: 'Which file or meeting?' };
  const project = await activeProject(ctx.workspaceId, (projectId ?? null) as string | null);
  if (project === false) return { ok: false, status: 400, error: 'That project isn’t open.' };
  return withWorkspace({ workspaceId: ctx.workspaceId }, async (tx) => {
    const item = (await tx.query(`select id, kind, subject from item where id = $1 and workspace_id = $2 and kind in ('file', 'event')`, [itemId, ctx.workspaceId])).rows[0] as
      | { id: string; kind: string; subject: string }
      | undefined;
    if (!item) return { ok: false as const, status: 404, error: 'That file or meeting isn’t in this workspace.' };
    await tx.query(`delete from project_link where workspace_id = $1 and item_id = $2`, [ctx.workspaceId, itemId]);
    if (project) await tx.query(`insert into project_link (workspace_id, project_id, item_id) values ($1, $2, $3) on conflict do nothing`, [ctx.workspaceId, project, itemId]);
    await tx.query(
      `insert into placement (workspace_id, subject, kind, target, set_by) values ($1, $2, 'project', $3, $4)
       on conflict (workspace_id, subject, kind) do update set target = excluded.target, set_by = excluded.set_by, set_at = now()`,
      [ctx.workspaceId, `item:${itemId}`, project, ctx.user.id],
    );
    await audit(tx, ctx.workspaceId, { actor: ctx.user.id, action: 'projects.item_placed', detail: { item: itemId, kind: item.kind, project } });
    return { ok: true as const, project };
  });
}

/**
 * A person, at a company (by its domain) or at none. From then on their mail counts as that company's: in the
 * projects Timmy finds, in where new mail is filed, and on the map. What the mail said is kept as it was.
 */
export async function placePerson(ctx: Ctx, email: unknown, domain: unknown): Promise<Result<{ company: string | null }>> {
  if (!ctx.rules.work) return { ok: false, status: 403, error: 'Your role can’t make changes in this workspace.' };
  if (typeof email !== 'string' || !EMAIL.test(email)) return { ok: false, status: 400, error: 'Which person?' };
  const d =
    domain === null || domain === undefined || domain === ''
      ? null
      : typeof domain === 'string'
        ? domain
            .trim()
            .toLowerCase()
            .replace(/^@/, '')
            .replace(/^https?:\/\//, '')
            .replace(/^www\./, '')
            .replace(/\/.*$/, '')
        : undefined;
  if (d === undefined || (d !== null && !DOMAIN.test(d))) return { ok: false, status: 400, error: 'A company is its web address, such as acme.com.' };
  const company = d ? `org:${d}` : null;
  return withWorkspace({ workspaceId: ctx.workspaceId }, async (tx) => {
    await tx.query(
      `insert into placement (workspace_id, subject, kind, target, set_by) values ($1, $2, 'company', $3, $4)
       on conflict (workspace_id, subject, kind) do update set target = excluded.target, set_by = excluded.set_by, set_at = now()`,
      [ctx.workspaceId, `person:${email.toLowerCase()}`, company, ctx.user.id],
    );
    await audit(tx, ctx.workspaceId, { actor: ctx.user.id, action: 'people.company_placed', detail: { company } });
    return { ok: true as const, company };
  });
}

/**
 * A person or a company in a project, or taken out of it. In it, their new mail is filed there, and their mail that
 * is in no project yet is filed now (when they belong to that project alone). Taken out, mail already filed stays
 * where it is: moving it is the person's call, thread by thread.
 */
export async function setBelongs(ctx: Ctx, subject: unknown, projectId: unknown, on: boolean): Promise<Result<{ filed: number }>> {
  if (!ctx.rules.work) return { ok: false, status: 403, error: 'Your role can’t make changes in this workspace.' };
  const key = typeof subject === 'string' ? subject.toLowerCase() : '';
  if (!(key.startsWith('person:') && EMAIL.test(key.slice(7))) && !(key.startsWith('org:') && DOMAIN.test(key.slice(4)))) return { ok: false, status: 400, error: 'Which person or company?' };
  const project = typeof projectId === 'string' ? await activeProject(ctx.workspaceId, projectId) : false;
  if (!project) return { ok: false, status: 400, error: 'That project isn’t open.' };
  return mutate<Result<{ filed: number }>>(ctx.workspaceId, 'projects', async (tx, loaded) => {
    if (!on) {
      await tx.query(`delete from project_key where workspace_id = $1 and project_id = $2 and key = $3`, [ctx.workspaceId, project, key]);
      await audit(tx, ctx.workspaceId, { actor: ctx.user.id, action: 'projects.key_removed', detail: { project, key: key.split(':')[0] } });
      return { result: { ok: true as const, filed: 0 } };
    }
    await tx.query(`insert into project_key (workspace_id, project_id, key) values ($1, $2, $3) on conflict do nothing`, [ctx.workspaceId, project, key]);
    await audit(tx, ctx.workspaceId, { actor: ctx.user.id, action: 'projects.key_added', detail: { project, key: key.split(':')[0] } });
    const mine = new Set(
      [
        loaded.workspace.owner_email ?? '',
        ...(await tx.query(`select lower(account_label) as a from connection where workspace_id = $1 and account_label is not null`, [ctx.workspaceId])).rows.map((r) => r.a as string),
      ]
        .map((x) => x.toLowerCase())
        .filter(Boolean),
    );
    // Only their own threads: the ones with someone whose mail is theirs.
    const overrides = await companyOverrides(tx, ctx.workspaceId);
    const isTheirs = (address: string) => (key.startsWith('person:') ? address.toLowerCase() === key.slice(7) : partyKey(address, overrides) === key);
    const theirs = new Set(loaded.state.threads.filter((t) => !t.project && t.participants.some((p) => p.startsWith('mail:') && isTheirs(p.slice(5)))).map((t) => t.id));
    const next = await sortIntoProjects(tx, ctx.workspaceId, loaded.state, theirs, mine);
    const filed = next.threads.filter((t, i) => t.project && !loaded.state.threads[i]?.project).length;
    return { state: next, result: { ok: true as const, filed } };
  });
}

/** One project merged into another, with the files, meetings and people the server keeps for each. */
export async function mergeProjectsFor(ctx: Ctx, fromId: unknown, intoId: unknown): Promise<Result<{ moved: string }>> {
  if (!ctx.rules.work) return { ok: false, status: 403, error: 'Your role can’t make changes in this workspace.' };
  if (typeof fromId !== 'string' || typeof intoId !== 'string' || !ID.test(fromId) || !ID.test(intoId)) return { ok: false, status: 400, error: 'Which projects?' };
  return mutate<Result<{ moved: string }>>(ctx.workspaceId, 'projects', async (tx, loaded) => {
    const m = mergeProjects(loaded.state, fromId, intoId);
    if (!m) return { result: { ok: false as const, status: 400, error: fromId === intoId ? 'A project can’t be merged into itself.' : 'Both projects have to be open.' } };
    const next = reduce(loaded, loaded.state, { type: 'mergeProject', from: fromId, into: intoId });
    for (const t of ['project_link', 'project_key'] as const) {
      const col = t === 'project_link' ? 'item_id' : 'key';
      await tx.query(`insert into ${t} (workspace_id, project_id, ${col}) select workspace_id, $3, ${col} from ${t} where workspace_id = $1 and project_id = $2 on conflict do nothing`, [
        ctx.workspaceId,
        fromId,
        intoId,
      ]);
      await tx.query(`delete from ${t} where workspace_id = $1 and project_id = $2`, [ctx.workspaceId, fromId]);
    }
    await tx.query(`update placement set target = $3 where workspace_id = $1 and kind = 'project' and target = $2`, [ctx.workspaceId, fromId, intoId]);
    await audit(tx, ctx.workspaceId, { actor: ctx.user.id, action: 'projects.merged', detail: { from: fromId, into: intoId, counts: m.counts } });
    return { state: next, result: { ok: true as const, moved: mergedText(m.counts) } };
  });
}
