import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { MemoryTree } from '../fs/memoryFs';
import { createMemoryGithub } from './memoryGithub';
import { decide, receive, type Questions } from './receive';
import type { Files } from './types';

function setup(files: Files) {
  const disk: MemoryTree = {};
  const github = createMemoryGithub(disk, 'n', '/n');
  github.remote.account = 'me';
  github.remote.files = files;
  disk.n = {};
  const host = github.notes('me/n', '/n');
  const base: Files = {};
  return { host, base, remote: github.remote, run: () => receive(host, base, { ...github.remote.files }) };
}
const nothing = { updated: [], merged: [], conflicts: [], pictures: [], deleted: [], failed: [] };
const never: Questions = {
  conflict: async () => null,
  picture: async () => null,
  deleted: async () => null,
};

describe('receive', () => {
  it('brings new and changed files, then has nothing to do', async () => {
    const t = setup({ 'a.md': '1\n', 'f/b.md': '2\n', 'f/p.png': 'png' });
    expect((await t.run()).updated).toEqual(['a.md', 'f/b.md', 'f/p.png']);
    expect(await t.host.local()).toEqual(t.remote.files);
    expect(await t.run()).toEqual(nothing);
    t.remote.files['a.md'] = '1!\n';
    expect(await t.run()).toEqual({ ...nothing, updated: ['a.md'] });
  });

  it('keeps what was changed, added or deleted only here', async () => {
    const t = setup({ 'a.md': '1\n', 'b.md': '2\n' });
    await t.run();
    await t.host.write('a.md', 'mine\n', '1\n');
    await t.host.trash('b.md', '2\n');
    await t.host.receive('new.md', 'new\n', null);
    expect(await t.run()).toEqual(nothing);
    expect(await t.host.local()).toEqual({ 'a.md': 'mine\n', 'new.md': 'new\n' });
  });

  it('merges different lines and keeps the line endings here', async () => {
    const t = setup({ 'a.md': '\uFEFF1\r\n2\r\n3\r\n' });
    await t.run();
    await t.host.write('a.md', '\uFEFF1 mine\r\n2\r\n3\r\n', '\uFEFF1\r\n2\r\n3\r\n');
    t.remote.files['a.md'] = '1\n2\n3 theirs\n';
    expect((await t.run()).merged).toEqual(['a.md']);
    expect((await t.host.local())['a.md']).toBe('\uFEFF1 mine\r\n2\r\n3 theirs\r\n');
    expect(await t.run()).toEqual(nothing);
  });

  it('leaves the same line to the user', async () => {
    const t = setup({ 'a.md': '1\n2\n' });
    await t.run();
    await t.host.write('a.md', 'mine\n2\n', '1\n2\n');
    t.remote.files['a.md'] = 'theirs\n2\n';
    const left = await t.run();
    expect(left).toEqual({ ...nothing, conflicts: ['a.md'] });
    await decide(t.host, t.base, t.remote.files, left, never);
    expect((await t.host.local())['a.md']).toBe('mine\n2\n');
    expect(await t.run()).toEqual(left);
    await decide(t.host, t.base, t.remote.files, left, { ...never, conflict: async () => 'both\n2\n' });
    expect((await t.host.local())['a.md']).toBe('both\n2\n');
    expect(await t.run()).toEqual(nothing);
  });

  it('asks about a file that was here before the first time', async () => {
    const t = setup({ 'a.md': 'theirs\n', 'same.md': 'same\n' });
    await t.host.receive('a.md', 'mine\n', null);
    await t.host.receive('same.md', 'same\n', null);
    expect(await t.run()).toEqual({ ...nothing, conflicts: ['a.md'] });
  });

  it('deletes only after a yes, and never a file changed here', async () => {
    const t = setup({ 'a.md': '1\n', 'b.md': '2\n', 'c.md': '3\n' });
    await t.run();
    await t.host.write('c.md', 'mine\n', '3\n');
    t.remote.files = {};
    const left = await t.run();
    expect(left).toEqual({ ...nothing, deleted: ['a.md', 'b.md'] });
    await decide(t.host, t.base, {}, left, never);
    expect(Object.keys(await t.host.local())).toHaveLength(3);
    await decide(t.host, t.base, {}, { ...left, deleted: ['a.md'] }, { ...never, deleted: async () => true });
    await decide(t.host, t.base, {}, { ...left, deleted: ['b.md'] }, { ...never, deleted: async () => false });
    expect(await t.host.local()).toEqual({ 'b.md': '2\n', 'c.md': 'mine\n' });
    expect(await t.run()).toEqual(nothing);
  });

  it('brings back a file deleted here but changed there', async () => {
    const t = setup({ 'a.md': '1\n' });
    await t.run();
    await t.host.trash('a.md', '1\n');
    t.remote.files['a.md'] = '2\n';
    expect((await t.run()).updated).toEqual(['a.md']);
  });

  it('asks which picture to keep', async () => {
    const t = setup({ 'p.png': '1' });
    await t.run();
    await t.host.write('p.png', 'mine', '1');
    t.remote.files['p.png'] = '2';
    const left = await t.run();
    expect(left).toEqual({ ...nothing, pictures: ['p.png'] });
    await decide(t.host, t.base, t.remote.files, left, { ...never, picture: async () => true });
    expect(await t.host.local()).toEqual({ 'p.png': '2' });
    expect(await t.run()).toEqual(nothing);
  });

  it('remembers what came before the connection was lost, and goes on later', async () => {
    const t = setup(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${i}.md`, `${i}\n`])));
    const { receive: get } = t.host;
    let n = 0;
    t.host.receive = async (...args) => {
      if (++n > 10) throw 'offline';
      return get(...args);
    };
    await expect(t.run()).rejects.toBe('offline');
    expect(t.base).toEqual(await t.host.local());
    t.host.receive = get;
    await t.run();
    expect(await t.host.local()).toEqual(t.remote.files);
  });

  it('a file that fails does not stop the others', async () => {
    const t = setup({ 'a.md': '1', 'b.md': '2' });
    const { receive: get } = t.host;
    t.host.receive = async (path, ...rest) => {
      if (path === 'a.md') throw 'locked';
      return get(path, ...rest);
    };
    expect(await t.run()).toEqual({ ...nothing, updated: ['b.md'], failed: ['a.md'] });
  });

  it('never loses a line written here', async () => {
    const lines = fc.array(fc.constantFrom('a', 'b', 'c', 'd'), { maxLength: 6 });
    await fc.assert(
      fc.asyncProperty(lines, lines, fc.nat(6), async (start, theirs, at) => {
        const t = setup({ 'a.md': start.join('\n') });
        await t.run();
        const mine: string[] = [...start];
        mine.splice(at, 0, 'MINE');
        await t.host.write('a.md', mine.join('\n'), start.join('\n'));
        t.remote.files['a.md'] = theirs.join('\n');
        await t.run();
        expect((await t.host.local())['a.md'].split('\n')).toContain('MINE');
      }),
    );
  });
});
