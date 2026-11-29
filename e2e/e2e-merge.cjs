// Merging two projects in the sample demo (src/state/projects-merge.ts): from a project's ⋯ menu, its threads and
// to-dos move to the other, it is archived saying where it went, the page goes to the project it went into, and Undo
// puts it all back.
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:5173/';
const assert = (c, m) => { if (!c) { throw new Error('FAIL: ' + m); } console.log('ok -', m); };
const KEY = 'timmy-state-v3';
const saved = (p) => p.evaluate((KEY) => JSON.parse(localStorage.getItem(KEY) || '{}'), KEY);
const until = async (p, test) => {
  for (let i = 0; i < 40; i++) {
    if (test(await saved(p))) return true;
    await p.waitForTimeout(100);
  }
  return false;
};

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(BASE);
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForTimeout(800);

  // Two open sample projects, the first with threads of its own.
  const st0 = await saved(p);
  const open = Object.values(st0.ws.projects).filter((x) => x.status === 'active');
  const count = (s, id) => s.threads.filter((t) => t.project === id).length;
  const from = open.find((x) => count(st0, x.id) > 0);
  const into = open.find((x) => x.id !== from.id);
  assert(from && into, `two open projects: ${from && from.name} into ${into && into.name}`);
  const before = { from: count(st0, from.id), into: count(st0, into.id) };

  await p.locator('.rail [aria-label="Projects"]').click();
  await p.locator('.pj-list').getByText(from.name).first().click();
  await p.getByRole('button', { name: 'More project actions' }).click();
  await p.getByRole('menuitem', { name: 'Merge into another project…' }).click();
  const dlg = p.getByRole('dialog', { name: `Merge ${from.name} into another project` });
  await dlg.waitFor();
  assert(new RegExp(`${before.from} thread`).test(await dlg.innerText()), 'the dialog says what will move');
  await dlg.getByLabel('Merge into').selectOption(into.id);
  await dlg.getByRole('button', { name: `Merge into ${into.name}` }).click();
  await p.locator('.toast', { hasText: `Merged ${from.name} into ${into.name}` }).waitFor();
  assert(await until(p, (s) => s.ws.projects[from.id].status === 'archived' && s.ws.projects[from.id].mergedInto === into.id), 'the first is archived, saying where it went');
  const st1 = await saved(p);
  assert(count(st1, from.id) === 0 && count(st1, into.id) === before.from + before.into, 'its threads are in the other now');
  assert(st1.ws.folders[from.folder].parent === 'f99', 'its folder is archived');
  assert(st1.route.view === 'project' && st1.route.id === into.id, 'the page goes to the project it went into');

  await p.locator('.toast', { hasText: `Merged ${from.name}` }).getByRole('button', { name: 'Undo' }).click();
  assert(await until(p, (s) => s.ws.projects[from.id].status === 'active' && s.threads.filter((t) => t.project === from.id).length === before.from), 'Undo puts it all back');

  assert(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await b.close();
})().catch((e) => { console.error(e.message || e); process.exit(1); });
