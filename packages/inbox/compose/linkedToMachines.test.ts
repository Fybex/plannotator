/**
 * linkedToMachines: with a linked machine, To's list is built from each machine's launch block. What this catches:
 * this computer's Orca folders (`orca_folders`) dropped on the way, so "Start new" lost them as soon as a machine was linked.
 */
import { expect, test } from 'bun:test';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { linkedToMachines } from './linkedToMachines';
import { HERE, type ToMachine } from './toMachines';

test("this computer's Orca folders survive a linked machine", () => {
  const launch = { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [{ id: 'prj_lw', name: 'lantern-web', root: '/Users/me/lantern-web', exists: true }], orca_folders: [{ name: 'tide-docs', root: '/Users/me/tide-docs' }] } as unknown as InboxComposeLaunch;
  const here: ToMachine = { key: HERE, machine: null, name: 'Lumen', self: true, asleep: false, since: null, home: '/Users/me', groups: [], launch: null, notice: null };
  const [mine] = linkedToMachines(here, [], new Map(), new Map(), null, launch);
  expect(mine!.launch?.orca_folders).toEqual([{ name: 'tide-docs', root: '/Users/me/tide-docs' }]);
});
