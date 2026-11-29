/**
 * Keeping what a project scan found (detect.ts). The person says, for each proposal, keep (perhaps renamed), merge
 * into another, or drop. What is kept becomes a project like one made by hand: a numbered folder under Work, a
 * running-notes page, a colour. Its threads are put in it (a thread already in a project stays where it is), its files
 * and meetings are linked to it, and the people or company it is about are remembered so their new mail is filed
 * into it (see sortIntoProjects). Everything here stays inside Timmy: nothing is written to a mailbox or a Drive.
 */
import type { Thread } from '../../../src/data/types';
import type { Project } from '../../../src/data/ws-types';
import type { State } from '../../../src/state/store';
import { applyOps, put, uid, type WsOp } from '../../../src/state/ws';
import { PROJECT_COLORS, WORK_FOLDER, colorVar, numTakenUnderWork, runningNotesOps, slugify, todayLabel } from '../../../src/areas/projects/lib';
import type { Tx } from '../db/pool';
import { audit } from '../gateway/gateway';
import { newId } from '../lib/ids';
import { mutate } from '../state/mutate';
import type { Proposal } from './detect';
import { companyOverrides, partyKey } from './parties';

export interface Choice {
  id: string;
  keep: boolean;
  name?: string;
  /** Merge this proposal into another kept one, or into a project the workspace has ('project:<id>'). */
  into?: string;
}

/** A file or meeting the person moved before keeping: to another proposal, into a project ('project:<id>'), or out of all of them (null). */
export interface Move {
  item: string;
  to: string | null;
}

export class ApplyError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const KIND_WORDS: Record<string, string> = { client: 'Client work', deal: 'A deal', hiring: 'Hiring', vendor: 'A supplier', internal: 'With colleagues', personal: 'Personal', other: '' };

/** The next free two-digit number under Work, from 10 up. */
function nextNum(state: State, taken: Set<string>): string | null {
  for (let n = 10; n <= 98; n++) {
    const num = String(n);
    if (!taken.has(num) && !numTakenUnderWork(state.ws, num)) return num;
  }
  return null;
}

export async function applyScan(
  workspaceId: string,
  userId: string,
  scanId: string,
  choices: Choice[],
  moves: Move[] = [],
): Promise<{ created: { id: string; name: string; threads: number; files: number; meetings: number }[]; added: { id: string; name: string; threads: number; files: number; meetings: number }[] }> {
  if (!Array.isArray(choices) || choices.length > 200) throw new ApplyError('Say what to do with each project found.');
  if (!Array.isArray(moves) || moves.length > 500) throw new ApplyError('Those moves can’t be applied.');
  return mutate(workspaceId, 'projects', async (tx, loaded) => {
    const row = (await tx.query(`select status, proposals from project_scan where id = $1 and workspace_id = $2 for update`, [scanId, workspaceId])).rows[0] as
      | { status: string; proposals: Proposal[] }
      | undefined;
    if (!row) throw new ApplyError('That scan doesn’t exist.', 404);
    if (row.status !== 'ready') throw new ApplyError(row.status === 'applied' ? 'These projects were already created.' : 'The scan hasn’t finished.', 409);
    const proposals = row.proposals.map((p) => ({ ...p, files: [...p.files], meetings: [...p.meetings] }));
    const byId = new Map(proposals.map((p) => [p.id, p]));
    const chosen = new Map<string, Choice>();
    for (const c of choices) {
      if (!c || typeof c.id !== 'string' || !byId.has(c.id)) throw new ApplyError('One of the choices is about a project the scan didn’t find.');
      chosen.set(c.id, c);
    }
    const open = (id: string) => loaded.state.ws.projects[id]?.status === 'active';
    const intoProject = (to: string | null | undefined) => (typeof to === 'string' && to.startsWith('project:') ? to.slice(8) : null);

    // Files and meetings the person moved: out of whichever group had them, into another, a project, or none.
    const placedTo = new Map<string, string | null>();
    const movedTo = new Map<string, string>();
    for (const m of moves) {
      if (!m || typeof m.item !== 'string' || (m.to !== null && typeof m.to !== 'string')) throw new ApplyError('Those moves can’t be applied.');
      const entry = proposals
        .flatMap((p) => [...p.files.map((f) => ({ file: f })), ...p.meetings.map((x) => ({ meeting: x }))])
        .find((e) => ('file' in e ? e.file.itemId : e.meeting.itemId) === m.item);
      if (!entry) throw new ApplyError('One of the moved files or meetings isn’t in what the scan found.');
      for (const p of proposals) {
        p.files = p.files.filter((f) => f.itemId !== m.item);
        p.meetings = p.meetings.filter((x) => x.itemId !== m.item);
      }
      const project = intoProject(m.to);
      if (m.to === null) placedTo.set(m.item, null);
      else if (project) {
        if (!open(project)) throw new ApplyError('One of the projects you moved something into isn’t open.');
        placedTo.set(m.item, project);
      } else {
        const target = byId.get(m.to);
        if (!target) throw new ApplyError('One of the moves is to a project the scan didn’t find.');
        if ('file' in entry) target.files.push(entry.file);
        else target.meetings.push(entry.meeting);
        movedTo.set(m.item, target.id);
      }
    }

    // What is kept as new projects, what is merged into one of them, and what goes into a project the workspace has.
    const kept = proposals.filter((p) => chosen.get(p.id)?.keep && !chosen.get(p.id)?.into);
    const keptIds = new Set(kept.map((p) => p.id));
    const merged = new Map<string, Proposal[]>(kept.map((p) => [p.id, [p]]));
    const additions = new Map<string, Proposal[]>();
    for (const p of proposals) {
      const c = chosen.get(p.id);
      if (!c?.into) continue;
      const project = intoProject(c.into);
      if (project) {
        if (!open(project)) throw new ApplyError('A project can only be added to one that is open.');
        (additions.get(project) ?? additions.set(project, []).get(project)!).push(p);
        continue;
      }
      if (!keptIds.has(c.into)) throw new ApplyError('A project can only be merged into one that is kept.');
      merged.get(c.into)!.push(p);
    }

    let state: State = loaded.state;
    const taken = new Set<string>();
    const created: { id: string; name: string; threads: number; files: number; meetings: number }[] = [];
    const added: { id: string; name: string; threads: number; files: number; meetings: number }[] = [];
    const claimed = new Set(state.threads.filter((t) => t.project).map((t) => t.id));
    const threadProject = new Map<string, string>();
    /** Which project each proposal's things went into. */
    const landed = new Map<string, string>();
    const fill = async (id: string, parts: Proposal[]) => {
      let threads = 0;
      for (const t of parts.flatMap((x) => x.threads)) {
        if (claimed.has(t) || threadProject.has(t)) continue;
        threadProject.set(t, id);
        threads++;
      }
      const items = [...new Set(parts.flatMap((x) => [...x.files.map((f) => f.itemId), ...x.meetings.map((m) => m.itemId)]))];
      for (const itemId of items)
        await tx.query(`insert into project_link (workspace_id, project_id, item_id) select $1, $2, id from item where id = $3 and workspace_id = $1 on conflict do nothing`, [
          workspaceId,
          id,
          itemId,
        ]);
      for (const key of new Set(parts.flatMap((x) => x.keys)))
        await tx.query(`insert into project_key (workspace_id, project_id, key) values ($1, $2, $3) on conflict do nothing`, [workspaceId, id, key]);
      for (const x of parts) landed.set(x.id, id);
      return { threads, files: parts.reduce((n, x) => n + x.files.length, 0), meetings: parts.reduce((n, x) => n + x.meetings.length, 0) };
    };
    for (const [i, p] of kept.entries()) {
      const parts = merged.get(p.id)!;
      const name = (chosen.get(p.id)?.name ?? p.name).replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!name) throw new ApplyError('A kept project needs a name.');
      const num = nextNum(state, taken);
      if (!num) throw new ApplyError('There are no free project numbers left under Work.');
      taken.add(num);
      const color = PROJECT_COLORS[i % PROJECT_COLORS.length]!.id;
      const folderId = state.ws.folders[`f02-${num}`] ? uid('folder') : `f02-${num}`;
      const base = slugify(name) || 'project';
      const id = state.ws.projects[base] || created.some((c) => c.id === base) ? uid(base) : base;
      const docId = uid('doc');
      const org = parts.find((x) => x.organization)?.organization;
      const project: Project = {
        id,
        num,
        name,
        color: colorVar(color),
        status: 'active',
        ...(org ? { client: org.name } : {}),
        ...(p.summary ? { goal: p.summary } : {}),
        folder: folderId,
        notesDoc: docId,
        sources: [docId],
      };
      const people = [...new Map(parts.flatMap((x) => x.people).map((x) => [x.email, x])).values()];
      const firstRow = [
        todayLabel(),
        `Project found by Timmy from your mail${KIND_WORDS[p.kind] ? ` (${KIND_WORDS[p.kind]!.toLowerCase()})` : ''}. ${
          people.length
            ? `People: ${people
                .slice(0, 5)
                .map((x) => x.name)
                .join(', ')}.`
            : ''
        }`.trim(),
        'Project page',
      ];
      // Made the way the New project dialog makes one: a folder under Work, a running-notes page, the project.
      const ops: WsOp[] = [put('folders', { id: folderId, num, name, parent: WORK_FOLDER, color: colorVar(color) }), ...runningNotesOps(project, docId, [firstRow]), put('projects', project)];
      state = { ...state, ws: applyOps(state.ws, ops) };
      created.push({ id, name, ...(await fill(id, parts)) });
    }
    // Into the workspace's own projects: their threads that are in no project yet, their files and meetings, and whose mail it is.
    for (const [id, parts] of additions) added.push({ id, name: state.ws.projects[id]!.name, ...(await fill(id, parts)) });
    // The files and meetings the person moved stay where they put them, whatever Timmy's own linking would say later.
    for (const [item, to] of movedTo) {
      const project = landed.get(to);
      if (project) placedTo.set(item, project);
    }
    for (const [item, project] of placedTo) {
      await tx.query(`delete from project_link where workspace_id = $1 and item_id = $2`, [workspaceId, item]);
      if (project)
        await tx.query(`insert into project_link (workspace_id, project_id, item_id) select $1, $2, id from item where id = $3 and workspace_id = $1 on conflict do nothing`, [
          workspaceId,
          project,
          item,
        ]);
      await tx.query(
        `insert into placement (workspace_id, subject, kind, target, set_by) select $1, $2, 'project', $3, $4 where exists (select 1 from item where id = $5 and workspace_id = $1)
         on conflict (workspace_id, subject, kind) do update set target = excluded.target, set_by = excluded.set_by, set_at = now()`,
        [workspaceId, `item:${item}`, project, userId, item],
      );
    }
    const filed = [...threadProject.keys()].length;
    const said = [
      created.length ? (created.length === 1 ? `created the project ${created[0]!.name}` : `created ${created.length} projects`) : '',
      added.length ? (added.length === 1 ? `added to ${added[0]!.name}` : `added to ${added.length} of your projects`) : '',
    ].filter(Boolean);
    const next: State = {
      ...loaded.state,
      ws: withTaskProjects(state.ws, threadProject),
      threads: loaded.state.threads.map((t) => (threadProject.has(t.id) ? ({ ...t, project: threadProject.get(t.id) } as Thread) : t)),
      activity: said.length
        ? [
            {
              id: newId('act'),
              at: new Date(),
              kind: 'triage' as const,
              text: `Timmy ${said.join(' and ')} from what it found in your mail, and put ${filed} thread${filed === 1 ? '' : 's'} in ${created.length + added.length === 1 ? 'it' : 'them'}.`,
            },
            ...loaded.state.activity,
          ]
        : loaded.state.activity,
    };
    // Once kept, what the scan found (subjects, names, addresses from the mail) is no longer needed, so it isn't kept.
    await tx.query(`update project_scan set status = 'applied', proposals = '[]'::jsonb, finished_at = coalesce(finished_at, now()) where id = $1`, [scanId]);
    await audit(tx, workspaceId, {
      actor: userId,
      action: 'projects.created_from_scan',
      detail: {
        scan: scanId,
        created: created.map((c) => c.id),
        added: added.map((c) => c.id),
        moved: moves.length,
        dropped: proposals.filter((p) => !chosen.get(p.id)?.keep && !chosen.get(p.id)?.into).length,
      },
    });
    return { state: next, result: { created, added } };
  });
}

/**
 * New mail into projects: a thread with no project, whose outside people all belong to the one project that claims
 * them (their company, or the person themselves), is put in that project. Called where mail is stored.
 */
export async function sortIntoProjects(tx: Tx, workspaceId: string, state: State, ids: Set<string>, mine: Set<string>): Promise<State> {
  const open = state.threads.filter((t) => ids.has(t.id) && !t.project);
  if (!open.length) return state;
  const { rows } = await tx.query(`select key, project_id from project_key where workspace_id = $1`, [workspaceId]);
  if (!rows.length) return state;
  const live = new Set(Object.values(state.ws.projects).filter((p) => p.status === 'active').map((p) => p.id));
  const claims = new Map<string, Set<string>>();
  for (const r of rows) if (live.has(r.project_id as string)) (claims.get(r.key as string) ?? claims.set(r.key as string, new Set()).get(r.key as string)!).add(r.project_id as string);
  if (!claims.size) return state;
  const { isAutomatedSender } = await import('../ontology/ontology');
  // A person put at a company by hand counts as that company's (projects/parties.ts).
  const overrides = await companyOverrides(tx, workspaceId);
  const placed = new Map<string, string>();
  for (const t of open) {
    const outside = t.participants
      .filter((p) => p.startsWith('mail:'))
      .map((p) => p.slice(5).toLowerCase())
      .filter((e) => !mine.has(e) && !isAutomatedSender(e));
    const projects = new Set<string>();
    for (const e of outside) {
      // A project that claims the person themselves wins over one that claims their company: it is more particular.
      const own = claims.get(`person:${e}`);
      for (const pid of own?.size ? own : (claims.get(partyKey(e, overrides)) ?? [])) projects.add(pid);
    }
    if (projects.size === 1) placed.set(t.id, [...projects][0]!);
  }
  if (!placed.size) return state;
  return { ...state, ws: withTaskProjects(state.ws, placed), threads: state.threads.map((t) => (placed.has(t.id) ? ({ ...t, project: placed.get(t.id) } as Thread) : t)) };
}

/** A thread's to-dos go into the project the thread goes into, unless the person already put them somewhere. */
function withTaskProjects(ws: State['ws'], threadProject: Map<string, string>): State['ws'] {
  const moved = Object.values(ws.tasks).filter((t) => t.thread && !t.project && threadProject.has(t.thread));
  if (!moved.length) return ws;
  return { ...ws, tasks: { ...ws.tasks, ...Object.fromEntries(moved.map((t) => [t.id, { ...t, project: threadProject.get(t.thread!)! }])) } };
}
