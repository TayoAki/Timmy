/*
 * Merging one project into another: everything that belongs to the first (its threads, to-dos, pages and files,
 * prompts, invoices, bids and the mail rules that file into it) belongs to the second from then on, and the first is
 * archived with its folder, as Archive does, saying where it went. Plain code, shared by the screens and the server
 * (server/src/projects/belong.ts moves what the server keeps: linked files and meetings, and whose mail goes there).
 */
import type { Thread } from '../data/types';
import type { Project, WS } from '../data/ws-types';
import { ARCHIVE_FOLDER } from '../areas/projects/lib';

export interface MergeCounts {
  threads: number;
  tasks: number;
  files: number;
  invoices: number;
  other: number;
}

type WithProject = { project?: string };

/** The state with `from` merged into `into`, and what moved. Null when it can't be: the same project, or one that isn't there or isn't open. */
export function mergeProjects<S extends { ws: WS; threads: Thread[]; rules: { mail?: { then: { project?: string } } }[] }>(
  s: S,
  fromId: string,
  intoId: string,
): { state: S; counts: MergeCounts; from: Project; into: Project } | null {
  const from = s.ws.projects[fromId];
  const into = s.ws.projects[intoId];
  if (!from || !into || from.id === into.id || from.status !== 'active' || into.status !== 'active') return null;
  const counts: MergeCounts = { threads: 0, tasks: 0, files: 0, invoices: 0, other: 0 };
  const move = <T extends WithProject>(rec: Record<string, T> | undefined, count: keyof MergeCounts): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(rec ?? {})) {
      if (v.project === from.id) {
        out[k] = { ...v, project: into.id };
        counts[count]++;
      } else out[k] = v;
    }
    return out;
  };
  // The first project's pages and files move into the second's folder; folders inside it move with them.
  const files: WS['files'] = {};
  for (const [k, f] of Object.entries(s.ws.files)) {
    const inFolder = f.folder === from.folder;
    const ofProject = f.project === from.id;
    if (inFolder || ofProject) counts.files++;
    files[k] = inFolder || ofProject ? { ...f, ...(inFolder ? { folder: into.folder } : {}), ...(ofProject ? { project: into.id } : {}) } : f;
  }
  const folders: WS['folders'] = {};
  for (const [k, f] of Object.entries(s.ws.folders)) folders[k] = f.id === from.folder ? { ...f, parent: ARCHIVE_FOLDER } : f.parent === from.folder ? { ...f, parent: into.folder } : f;
  const threads = s.threads.map((t) => {
    if (t.project !== from.id) return t;
    counts.threads++;
    return { ...t, project: into.id } as Thread;
  });
  const rules = s.rules.map((r) => {
    if (r.mail?.then.project !== from.id) return r;
    counts.other++;
    return { ...r, mail: { ...r.mail, then: { ...r.mail.then, project: into.id } } };
  });
  const ws: WS = {
    ...s.ws,
    files,
    folders,
    tasks: move(s.ws.tasks, 'tasks'),
    prompts: move(s.ws.prompts, 'other'),
    invoices: move(s.ws.invoices, 'invoices'),
    bids: move(s.ws.bids, 'other'),
    projects: {
      ...s.ws.projects,
      [from.id]: { ...from, status: 'archived', mergedInto: into.id },
      // What Timmy reads when drafting for the first project is read for the second too.
      [into.id]: { ...into, sources: [...new Set([...into.sources, ...from.sources])], ...(!into.client && from.client ? { client: from.client } : {}) },
    },
  };
  return { state: { ...s, ws, threads, rules }, counts, from, into };
}

/** "12 threads, 3 to-dos and 2 files" — what a merge moved, for the toast and the activity log. */
export function mergedText(c: MergeCounts): string {
  const parts = [
    c.threads && `${c.threads} thread${c.threads === 1 ? '' : 's'}`,
    c.tasks && `${c.tasks} to-do${c.tasks === 1 ? '' : 's'}`,
    c.files && `${c.files} page${c.files === 1 ? '' : 's'} and file${c.files === 1 ? '' : 's'}`,
    c.invoices && `${c.invoices} invoice${c.invoices === 1 ? '' : 's'}`,
    c.other && `${c.other} other item${c.other === 1 ? '' : 's'}`,
  ].filter(Boolean) as string[];
  if (!parts.length) return 'nothing else';
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}
