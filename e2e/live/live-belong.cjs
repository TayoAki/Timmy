// What belongs to what, on a real workspace (src/live/DetectProjects.tsx, src/live/PeopleMap.tsx, server/src/projects):
// a scan that finds the same work as a project made by hand offers to add to it; a file is moved out before keeping;
// on the map a person is put at a company and in a project; and one project is merged into another from its menu.
const { ok, open, signUp, api, connectApp, connectGmail, run } = require('./lib.cjs');

const SHOTS = process.env.SHOTS;

run('live-belong', async (browser) => {
  const { page, errors } = await open(browser, SHOTS ? { viewport: { width: 1440, height: 960 } } : {});
  await signUp(page, { name: 'Grace Hopper' });
  await connectGmail(page, 'grace@mycompany.test');
  await connectApp(page, 'Google Drive', 'grace@mycompany.test');
  await api(page, 'POST', '/api/test/fake', { op: 'file', file: { name: 'Acme redesign brief', owner: 'dana@acme.test' } });
  const mails = [
    ['Dana Whitfield <dana@acme.test>', 'Website redesign kickoff'],
    ['Sam Rivera <sam@acme.test>', 'Homepage wireframes'],
    ['Dana Whitfield <dana@acme.test>', 'Redesign budget question'],
    ['Lee Park <lee@northwind.test>', 'Northwind renewal terms'],
    ['Lee Park <lee@northwind.test>', 'Renewal: signed order form'],
    ['Jo Freelancer <jo.design@gmail.com>', 'Logo sketches'],
    ['Jo Freelancer <jo.design@gmail.com>', 'Logo round two'],
  ];
  for (const [from, subject] of mails) await api(page, 'POST', '/api/test/fake', { op: 'deliver', message: { from, subject, body: 'Could you take a look at this?' } });
  const slices = async () => (await api(page, 'GET', '/api/v1/state')).body.slices;
  const until = async (test) => {
    for (let i = 0; i < 100; i++) {
      const s = await slices();
      if (test(s)) return s;
      await page.waitForTimeout(150);
    }
    return null;
  };
  await until((s) => s.threads.length >= 7);
  // A project the person made by hand, before any scan.
  const made = await api(page, 'POST', '/api/v1/commands', {
    id: `pj-${Date.now()}`,
    action: { type: 'ws', ops: [{ op: 'put', col: 'folders', item: { id: 'f02-10', num: '10', name: 'Acme website', parent: 'f02', color: 'var(--c-blue)' } }, { op: 'put', col: 'projects', item: { id: 'acme-site', num: '10', name: 'Acme website', color: 'var(--c-blue)', status: 'active', client: 'Acme', folder: 'f02-10', sources: [] } }] },
  });
  ok(made.body.ok, 'a project made by hand: Acme website');

  // Detect: Acme is the same work as it, so it is offered as an addition.
  await page.click('button[aria-label="Projects"]');
  await page.getByRole('button', { name: 'Detect projects' }).click();
  const dialog = page.getByRole('dialog', { name: 'Detect projects' });
  await dialog.getByRole('button', { name: 'Scan my mail' }).click();
  const found = page.getByRole('dialog', { name: /Timmy found 3 projects/ });
  await found.waitFor({ timeout: 60000 });
  const list = found.getByRole('list', { name: 'Projects found' });
  const acme = list.locator('.dp-item', { hasText: 'The same work as your project Acme website' });
  ok((await acme.count()) === 1 && (await acme.getByLabel(/^Merge .* into$/).inputValue()) === 'project:acme-site', 'Acme is offered as the same work as the project made by hand, to add to it');
  ok(/3 new threads/.test(await acme.innerText()), 'with how many of its threads are new to it');

  // Move the file out before keeping, and drop Jo.
  await acme.locator('summary', { hasText: 'Files and meetings' }).click();
  await acme.getByLabel('Move Acme redesign brief').selectOption({ label: 'In no project' });
  ok(/Acme redesign brief → in no project/.test(await found.getByLabel('Files and meetings you moved').innerText()), 'a moved file is listed, with Put back');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/belong-detect.png` });
  await list.locator('.dp-item', { hasText: 'Logo sketches' }).getByRole('checkbox').uncheck();
  const keep = found.getByRole('button', { name: 'Create 1 project and add to 1 of yours' });
  ok((await keep.count()) === 1, 'the button says one new project and one addition');
  await keep.click();
  await page.getByText(/Created Northwind work and added to Acme website and put 5 threads in them/).waitFor();
  ok(true, 'keeping says what was made and added to');
  const s1 = await until((s) => s.threads.filter((t) => t.project === 'acme-site').length === 3);
  ok(s1 && Object.keys(s1['ws.projects']).length === 2, 'Acme’s threads went into the project made by hand, and no second Acme project was made');
  const links = await api(page, 'GET', '/api/v1/projects/acme-site/links');
  ok(links.body.files.length === 0, 'the file moved out is in no project');
  const north = Object.values(s1['ws.projects']).find((p) => p.name === 'Northwind work');

  // The map: Jo, on personal mail, is put at Acme, then in Northwind's project.
  await page.click('button[aria-label="People"]');
  await page.getByRole('tab', { name: 'Map' }).click();
  const canvas = page.locator('.pm-canvas');
  await canvas.locator('.react-flow__node.pm-person', { hasText: 'Jo Freelancer' }).waitFor();
  await canvas.locator('.react-flow__node.pm-person', { hasText: 'Jo Freelancer' }).dispatchEvent('click');
  const panel = page.locator('.pm-details');
  await panel.getByLabel('Company for Jo Freelancer').selectOption('acme.test');
  await page.locator('.toast', { hasText: 'Jo Freelancer is at Acme now' }).waitFor();
  await panel.getByText('You set this.').waitFor();
  ok((await panel.getByLabel('Company for Jo Freelancer').inputValue()) === 'acme.test', 'Jo is put at Acme, and the map says so');
  await panel.getByLabel('Add Jo Freelancer to a project').selectOption({ label: 'Northwind work' });
  await page.locator('.toast', { hasText: /new mail goes to Northwind work, and 2 of their threads went there now/ }).waitFor();
  ok(!!(await panel.locator('.pm-chip', { hasText: 'Northwind work' }).waitFor({ timeout: 10000 }).then(() => true).catch(() => false)), 'put in Northwind’s project, their two threads go there now, and the panel lists it');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/belong-map.png` });
  ok(await until((s) => s.threads.filter((t) => t.project === north.id).length === 4), 'on the server too');

  // Merge Northwind into Acme website from the project's menu.
  await page.click('button[aria-label="Projects"]');
  await page.locator('.pj-list').getByText('Northwind work').first().click();
  await page.getByRole('button', { name: 'More project actions' }).click();
  await page.getByRole('menuitem', { name: 'Merge into another project…' }).click();
  const merge = page.getByRole('dialog', { name: 'Merge Northwind work into another project' });
  await merge.getByLabel('Merge into').selectOption('acme-site');
  await merge.getByRole('button', { name: 'Merge into Acme website' }).click();
  await page.locator('.toast', { hasText: /Merged Northwind work into Acme website: 4 threads/ }).waitFor();
  const s2 = await until((s) => s['ws.projects'][north.id]?.status === 'archived');
  ok(s2 && s2['ws.projects'][north.id].mergedInto === 'acme-site' && s2.threads.filter((t) => t.project === 'acme-site').length === 7, 'Northwind is archived into Acme website, with its threads');

  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
});
