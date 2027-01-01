import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { MemoryTree } from '../fs/memoryFs';
import { createMemoryGithub, type MemoryGithub } from './memoryGithub';
import { decide } from './receive';
import { countUnsent, decideGone, newNotes, sync } from './sync';
import type { Files } from './types';

/** A computer with its own notes folder; `remote` can be another computer's, to share it. */
function computer(shared?: MemoryGithub['remote'], files: Files = {}) {
  const disk: MemoryTree = { n: {} };
  const github = createMemoryGithub(disk, 'n', '/n');
  const remote = shared ?? Object.assign(github.remote, { account: 'me', files });
  if (shared) {
    // Everything of the other one, seen through this one's own commit numbers.
    for (const key of Object.keys(shared) as (keyof typeof shared)[])
      Object.defineProperty(github.remote, key, {
        get: () => shared[key],
        set: (value) => Object.assign(shared, { [key]: value }),
      });
  }
  const notes = newNotes('me/n', github.notes('me/n', '/n'), {});
  const local = () => notes.host.local();
  return {
    github,
    notes,
    remote,
    local,
    run: () => sync(github, notes),
    async put(path: string, text: string) {
      const was = (await local())[path];
      if (was === undefined) await notes.host.receive(path, text, null);
      else await notes.host.write(path, text, was);
    },
    remove: async (path: string) => notes.host.trash(path, (await local())[path]),
  };
}

describe('sync', () => {
  it('sends new and changed files as one commit, then has nothing to do', async () => {
    const pc = computer(undefined, { 'a.md': '1\n', 'b.md': '2\n' });
    await pc.run();
    expect(pc.remote.sent).toEqual([]);
    await pc.put('a.md', '1!\n');
    expect((await pc.run()).sent).toEqual(['a.md']);
    await pc.put('a.md', '1!!\n');
    await pc.put('새 글.md', '글\n');
    await pc.put('images/p.png', 'png');
    await pc.run();
    expect(pc.remote.files).toEqual(await pc.local());
    expect(pc.remote.sent).toEqual(['a.md 고침', '노트 3개 바꿈\n\nimages/p.png 추가\na.md 고침\n새 글.md 추가']);
    expect(await pc.run()).toEqual({ got: [], skipped: [], sent: [] });
  });

  it('keeps what could not be sent for later, also over a restart', async () => {
    const pc = computer(undefined, { 'a.md': '1\n' });
    await pc.run();
    await pc.put('a.md', 'mine\n');
    pc.remote.online = false;
    await expect(pc.run()).rejects.toBe('offline');
    expect(await countUnsent(pc.notes)).toBe(1);
    pc.remote.online = true;
    await sync(pc.github, newNotes('me/n', pc.notes.host, pc.notes.base));
    expect(pc.remote.files).toEqual({ 'a.md': 'mine\n' });
  });

  it('still receives when sending is not allowed', async () => {
    const pc = computer(undefined, { 'a.md': '1\n', 'b.md': '2\n' });
    await pc.run();
    await pc.put('a.md', 'mine\n');
    pc.remote.writable = false;
    pc.remote.files = { ...pc.remote.files, 'b.md': '2!\n' };
    await expect(pc.run()).rejects.toBe('readonly');
    expect(await pc.local()).toEqual({ 'a.md': 'mine\n', 'b.md': '2!\n' });
  });

  it('receives a commit made elsewhere at the last moment before sending again', async () => {
    const pc = computer(undefined, { 'a.md': '1\n2\n3\n' });
    await pc.run();
    await pc.put('a.md', '1 mine\n2\n3\n');
    const { send } = pc.notes.host;
    pc.notes.host.send = (...args) => {
      pc.notes.host.send = send;
      pc.remote.files = { 'a.md': '1\n2\n3 theirs\n' };
      return send(...args);
    };
    await pc.run();
    expect(pc.remote.files).toEqual({ 'a.md': '1 mine\n2\n3 theirs\n' });
    expect(await pc.local()).toEqual(pc.remote.files);
  });

  it('does not take an old answer of GitHub for news', async () => {
    const pc = computer(undefined, { 'a.md': 'old\n' });
    await pc.run();
    const old = (await pc.github.head('me/n', null))!;
    await pc.put('a.md', 'new\n');
    await pc.run();
    const { head } = pc.github;
    pc.github.head = async () => ({ ...old, etag: 'other server' });
    await pc.run();
    expect(await pc.local()).toEqual({ 'a.md': 'new\n' });
    pc.github.head = head;
    await pc.run();
    expect(pc.remote.files).toEqual({ 'a.md': 'new\n' });
  });

  it('sends nothing of a file the user still has to decide about', async () => {
    const pc = computer(undefined, { 'a.md': '1\n' });
    await pc.run();
    await pc.put('a.md', 'mine\n');
    pc.remote.files = { 'a.md': 'theirs\n' };
    await pc.run();
    expect(pc.notes.left?.conflicts).toEqual(['a.md']);
    expect(pc.remote.files).toEqual({ 'a.md': 'theirs\n' });
    await decide(pc.notes.host, pc.notes.base, pc.notes.remote, pc.notes.left!, {
      conflict: async () => 'both\n',
      picture: async () => null,
      deleted: async () => null,
    });
    await pc.run();
    expect(pc.remote.files).toEqual({ 'a.md': 'both\n' });
  });

  it('deletes on GitHub only after a yes; no brings the file back', async () => {
    const pc = computer(undefined, { 'a.md': '1\n', 'b.md': '2\n' });
    await pc.run();
    await pc.remove('a.md');
    await pc.run();
    expect(pc.notes.gone).toEqual(['a.md']);
    await decideGone(pc.notes, async () => null);
    await pc.run();
    expect(Object.keys(pc.remote.files)).toEqual(['a.md', 'b.md']);
    await decideGone(pc.notes, async () => false);
    await pc.run();
    expect(await pc.local()).toEqual({ 'a.md': '1\n', 'b.md': '2\n' });
    expect(pc.remote.sent).toEqual([]);
    await pc.remove('a.md');
    await pc.run();
    await decideGone(pc.notes, async () => true);
    await pc.run();
    expect(pc.remote.files).toEqual({ 'b.md': '2\n' });
    expect(pc.remote.sent).toEqual(['a.md 삭제']);
    expect(pc.notes.gone).toEqual([]);
  });

  it('a yes does not count for a file changed on GitHub since', async () => {
    const pc = computer(undefined, { 'a.md': '1\n' });
    await pc.run();
    await pc.remove('a.md');
    await pc.run();
    await decideGone(pc.notes, async () => true);
    pc.remote.files = { 'a.md': '2\n' };
    await pc.run();
    expect(await pc.local()).toEqual({ 'a.md': '2\n' });
    expect(pc.remote.files).toEqual({ 'a.md': '2\n' });
  });

  it('a name that only changes case is not a deletion', async () => {
    const pc = computer(undefined, { 'Memo.md': '1\n' });
    await pc.run();
    await pc.remove('Memo.md');
    await pc.put('memo.md', '1\n');
    await pc.run();
    expect(pc.remote.files).toEqual({ 'memo.md': '1\n' });
    expect(pc.notes.gone).toEqual([]);
  });

  it('sends many files in steps and goes on after the limit', async () => {
    const pc = computer(undefined, {});
    await pc.run();
    for (let i = 0; i < 70; i++) await pc.put(`${i}.png`, `${i}`);
    const { send } = pc.notes.host;
    let n = 0;
    pc.notes.host.send = async (...args) => {
      if (++n === 2) throw 'limit';
      return send(...args);
    };
    await expect(pc.run()).rejects.toBe('limit');
    expect(Object.keys(pc.remote.files)).toHaveLength(30);
    expect(await countUnsent(pc.notes)).toBe(40);
    await pc.run();
    expect(pc.remote.files).toEqual(await pc.local());
  });

  it('two computers end up the same and no written line is lost', async () => {
    const step = fc.record({
      who: fc.nat(1),
      file: fc.constantFrom('a.md', 'b.md'),
      at: fc.nat(8),
      act: fc.constantFrom('write', 'write', 'sync', 'offline'),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 14 }), async (steps) => {
        const one = computer(undefined, { 'a.md': '1\n2\n3\n4\n', 'b.md': '1\n2\n' });
        const two = computer(one.remote);
        const pcs = [one, two];
        const written: string[] = [];
        /** Both sides of a question are kept. */
        const settle = async (pc: typeof one) => {
          await pc.run();
          if (!pc.notes.left) return;
          pc.notes.etag = null;
          await decide(pc.notes.host, pc.notes.base, pc.notes.remote, pc.notes.left, {
            conflict: async (_path, chunks) => chunks.flatMap((c) => c.same ?? [...c.mine, ...c.theirs]).join('\n'),
            picture: async () => null,
            deleted: async () => null,
          });
          pc.notes.left = null;
          await pc.run();
        };
        for (const pc of pcs) await pc.run();
        for (const [i, { who, file, at, act }] of steps.entries()) {
          const pc = pcs[who];
          if (act === 'write') {
            const lines = (await pc.local())[file].split('\n');
            lines.splice(Math.min(at, lines.length - 1), 0, `W${i}`);
            written.push(`W${i}`);
            await pc.put(file, lines.join('\n'));
          } else if (act === 'sync') await settle(pc);
          else {
            one.remote.online = false;
            await pc.run().catch(() => {});
            one.remote.online = true;
          }
        }
        for (let i = 0; i < 2; i++) for (const pc of pcs) await settle(pc);
        expect(await one.local()).toEqual(one.remote.files);
        expect(await two.local()).toEqual(one.remote.files);
        const all = Object.values(one.remote.files).join('\n').split('\n');
        for (const line of written) expect(all).toContain(line);
      }),
    );
  });
});
