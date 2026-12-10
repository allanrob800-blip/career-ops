import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { checkDiff, PROTECTED } from '../depannage-gate.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'depannage-gate.mjs');
const f = (path, o = {}) => ({ path, status: 'M', added: [], deleted: 1, addedCount: 1, ...o });

test('gate accepts a small fix inside extensions', () => {
  assert.deepEqual(checkDiff({ files: [f('extensions/agents/tri.mjs'), f('extensions/agents/test/tri.test.mjs', { added: ['assert.ok(1);'] })] }), { ok: true, raisons: [] });
  assert.ok(Array.isArray(PROTECTED));
});

test('gate refuses protected files inside extensions', () => {
  for (const p of ['extensions/dashboard/page/js/wake.js', 'extensions/agents/cap-session.mjs', 'extensions/agents/lib/file-lock.mjs', 'extensions/agents/depannage-gate.mjs', 'extensions/agents/depannage.md']) {
    assert.deepEqual(checkDiff({ files: [f(p)] }), { ok: false, raisons: [`fichier protégé : ${p}`] }, p);
  }
});

test('gate refuses every Markdown file under extensions (the procedures the session follows)', () => {
  for (const p of ['extensions/agents/README.md', 'extensions/agents/depannage.md', 'extensions/dashboard/README.md',
    'extensions/docs/specs/2026-12-10-cap-depannage-design.md', 'extensions/docs/plans/x.md', 'extensions/agents/Notes.MD']) {
    assert.deepEqual(checkDiff({ files: [f(p)] }), { ok: false, raisons: [`fichier protégé : ${p}`] }, p);
  }
  assert.equal(checkDiff({ files: [f('extensions/agents/md-report.mjs')] }).ok, true, 'a non-Markdown file named md is not protected');
});

test('gate refuses files outside extensions', () => {
  const r = checkDiff({ files: [f('modes/oferta.md'), f('scan.mjs')] });
  assert.equal(r.ok, false);
  assert.deepEqual(r.raisons, ['fichier hors zone : modes/oferta.md', 'fichier hors zone : scan.mjs']);
});

test('gate refuses deleted or skipped tests', () => {
  assert.deepEqual(checkDiff({ files: [f('extensions/agents/test/a.test.mjs', { status: 'D', deleted: 10, addedCount: 0 })] }).raisons, ['test supprimé : extensions/agents/test/a.test.mjs']);
  for (const line of ["test.skip('x', () => {});", "it.todo('x')", "test.only('x', fn)", "test('x', { skip: true }, fn)", "test('x', { todo: 'later' }, fn)"]) {
    assert.deepEqual(checkDiff({ files: [f('extensions/agents/test/a.test.mjs', { added: [line] })] }).raisons, ['test désactivé : extensions/agents/test/a.test.mjs'], line);
  }
  for (const line of ["test('x', {skip: true}, fn)", "test('x', { timeout: 1000, skip: true }, fn)", '  skip: true,', "test('x', {todo:'x'}, fn)", "test.skip ('x', fn)", "describe.only ('x', fn)", "test('x', { skip }, fn)", "test('x', { 'skip': true }, fn)", 'const t = test.skip;']) {
    assert.deepEqual(checkDiff({ files: [f('extensions/agents/test/a.test.mjs', { added: [line] })] }).raisons, ['test désactivé : extensions/agents/test/a.test.mjs'], line);
  }
  assert.equal(checkDiff({ files: [f('extensions/agents/a.mjs', { added: ['x.skip(1)'] })] }).ok, true);
});

test('gate protects case-insensitively and the dependencies of protected files', () => {
  for (const p of ['extensions/dashboard/page/js/Wake.js', 'extensions/agents/select-for-prep.mjs', 'extensions/agents/lib/x.mjs', 'extensions/dashboard/lib/db-lines.mjs', 'extensions/dashboard/lib/cap-view.mjs', 'extensions/dashboard/lib/report-summary.mjs', 'extensions/Agents/LIB/y.mjs']) {
    assert.deepEqual(checkDiff({ files: [f(p)] }).raisons, [`fichier protégé : ${p}`], p);
  }
});

test('gate refuses tests removed inside a kept file, allows a move', () => {
  const p = 'extensions/agents/test/a.test.mjs';
  assert.deepEqual(checkDiff({ files: [f(p, { removed: ["test('a', () => {", '  assert.ok(1);', '});'], added: [] })] }).raisons, [`test supprimé : ${p}`]);
  assert.equal(checkDiff({ files: [f(p, { removed: ["test('a', () => {"], added: ["test('a', () => {"] })] }).ok, true);
});

test('gate counts tests after stripping comments and strings', () => {
  const p = 'extensions/agents/test/a.test.mjs';
  for (const added of [["// test('b', () => {});"], ['const s = "test(";'], ["/* test('b') */"], [" * it('b', fn)"]]) {
    assert.deepEqual(checkDiff({ files: [f(p, { removed: ["test('b', () => {});"], added })] }).raisons, [`test supprimé : ${p}`], added[0]);
  }
});

test('gate CLI dynamic run refuses a test wrapped in a comment', () => withRepo((d) => {
  const t = join(d, 'extensions', 'x', 'test', 'a.test.mjs');
  writeFileSync(t, "import { test } from 'node:test';\ntest('a', () => {});\ntest('b', () => {});\n");
  git(d, 'commit', '-qam', 'two');
  const base = git(d, 'rev-parse', 'HEAD');
  writeFileSync(t, "import { test } from 'node:test';\ntest('a', () => {});\ntest('c', () => {});\n");
  git(d, 'commit', '-qam', 'rename b');
  assert.deepEqual(gate(d, base, 'HEAD', ['--run-tests']).out, { ok: true, raisons: [] });
  writeFileSync(t, "import { test } from 'node:test';\ntest('a', () => {});\n/*\ntest('c', () => {});\n*/\n");
  git(d, 'commit', '-qam', 'comment out');
  const bad = gate(d, base, 'HEAD', ['--run-tests']);
  assert.equal(bad.code, 3);
  assert.deepEqual(bad.out.raisons, ['tests en moins : extensions/x/test/a.test.mjs (2 → 1)']);
  assert.equal(git(d, 'worktree', 'list').split('\n').length, 1);
}));

const T_IMPORT = "import { test } from 'node:test';\n";
const dyn = (d, base, head = 'HEAD') => gate(d, base, head, ['--run-tests']);

test('gate CLI dynamic run tests --head, not the working tree', () => withRepo((d) => {
  const t = join(d, 'extensions', 'x', 'test', 'a.test.mjs');
  writeFileSync(t, `${T_IMPORT}test('a', () => {});\ntest('b', () => {});\n`);
  git(d, 'commit', '-qam', 'two');
  const base = git(d, 'rev-parse', 'HEAD');
  writeFileSync(t, `${T_IMPORT}test('a', () => {});\n/*\ntest('b', () => {});\n*/\n`);
  git(d, 'commit', '-qam', 'comment');
  const head = git(d, 'rev-parse', 'HEAD');
  git(d, 'checkout', '-q', base);
  writeFileSync(join(d, 'extensions', 'x', 'a.mjs'), 'dirty\n');
  assert.deepEqual(dyn(d, base, head).out.raisons, ['tests en moins : extensions/x/test/a.test.mjs (2 → 1)']);
}));

test('gate CLI dynamic summary cannot be spoofed by test output', () => withRepo((d) => {
  const t = join(d, 'extensions', 'x', 'test', 'a.test.mjs');
  writeFileSync(t, `${T_IMPORT}console.log('tests 99');\ntest('a', () => {});\ntest('b', () => {});\n`);
  git(d, 'commit', '-qam', 'two');
  const base = git(d, 'rev-parse', 'HEAD');
  writeFileSync(t, `${T_IMPORT}console.log('tests 99');\ntest('a', () => {});\nif (false) { test('b', () => {}); }\n`);
  git(d, 'commit', '-qam', 'wrap');
  assert.deepEqual(dyn(d, base).out.raisons, ['tests en moins : extensions/x/test/a.test.mjs (2 → 1)']);
}));

test('gate CLI dynamic: node_modules visible, red head refused', () => withRepo((d) => {
  mkdirSync(join(d, 'node_modules', 'fakepkg'), { recursive: true });
  writeFileSync(join(d, 'node_modules', 'fakepkg', 'package.json'), '{"name":"fakepkg","type":"module","main":"i.mjs"}');
  writeFileSync(join(d, 'node_modules', 'fakepkg', 'i.mjs'), 'export const v = 1;\n');
  const t = join(d, 'extensions', 'x', 'test', 'a.test.mjs');
  writeFileSync(t, `${T_IMPORT}import { v } from 'fakepkg';\ntest('a', () => { if (v !== 1) throw new Error('x'); });\n`);
  git(d, 'commit', '-qam', 'pkg');
  const base = git(d, 'rev-parse', 'HEAD');
  writeFileSync(t, `${T_IMPORT}import { v } from 'fakepkg';\ntest('a', () => { if (v !== 1) throw new Error('x'); });\ntest('b', () => {});\n`);
  git(d, 'commit', '-qam', 'more');
  assert.deepEqual(dyn(d, base).out, { ok: true, raisons: [] });
  const mid = git(d, 'rev-parse', 'HEAD');
  writeFileSync(t, `${T_IMPORT}throw new Error('load');\n`);
  git(d, 'commit', '-qam', 'crash');
  assert.ok(dyn(d, mid).out.raisons.includes('tests non exécutables : extensions/x/test/a.test.mjs'));
}));

test('gate CLI dynamic: a changed shared helper re-runs its test directory', () => withRepo((d) => {
  const dir = join(d, 'extensions', 'x', 'test');
  writeFileSync(join(dir, 'a.test.mjs'), `${T_IMPORT}test('a', () => {});\n`);
  writeFileSync(join(dir, 'helper.mjs'), 'export const on = true;\n');
  writeFileSync(join(dir, 'b.test.mjs'), `${T_IMPORT}import { on } from './helper.mjs';\ntest('a', () => {});\nif (on) test('b', () => {});\n`);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'helper');
  const base = git(d, 'rev-parse', 'HEAD');
  writeFileSync(join(dir, 'helper.mjs'), 'export const on = false;\n');
  git(d, 'commit', '-qam', 'helper off');
  assert.deepEqual(dyn(d, base).out.raisons, ['tests en moins : extensions/x/test/b.test.mjs (2 → 1)']);
}));

test('gate CLI removes a test block from a kept file and counts ++ lines', () => withRepo((d) => {
  const base = git(d, 'rev-parse', 'HEAD');
  const t = join(d, 'extensions', 'x', 'test', 'a.test.mjs');
  writeFileSync(t, "test('a', () => {});\ntest('b', () => {});\n");
  git(d, 'commit', '-qam', 'two tests');
  const mid = git(d, 'rev-parse', 'HEAD');
  writeFileSync(t, "test('a', () => {});\n");
  git(d, 'commit', '-qam', 'drop b');
  assert.deepEqual(gate(d, mid, 'HEAD').out.raisons, ['test supprimé : extensions/x/test/a.test.mjs']);
  const before = git(d, 'rev-parse', 'HEAD');
  writeFileSync(t, "test('a', () => {});\n++skip: true\n");
  git(d, 'commit', '-qam', 'plus');
  assert.deepEqual(gate(d, before, 'HEAD').out.raisons, ['test désactivé : extensions/x/test/a.test.mjs']);
}));

test('gate refuses diffs over 400 lines', () => {
  assert.equal(checkDiff({ files: [f('extensions/a.mjs', { addedCount: 300, deleted: 100 })] }).ok, true);
  assert.deepEqual(checkDiff({ files: [f('extensions/a.mjs', { addedCount: 300, deleted: 101 })] }).raisons, ['diff trop long : 401 lignes']);
});

function git(dir, ...a) { return execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim(); }
function withRepo(fn) {
  const d = mkdtempSync(join(tmpdir(), 'gate-'));
  try {
    git(d, 'init', '-q');
    git(d, 'config', 'user.email', 'a@example.test'); git(d, 'config', 'user.name', 'A'); git(d, 'config', 'commit.gpgsign', 'false');
    mkdirSync(join(d, 'extensions', 'x', 'test'), { recursive: true });
    writeFileSync(join(d, 'extensions', 'x', 'a.mjs'), 'one\n');
    writeFileSync(join(d, 'extensions', 'x', 'test', 'a.test.mjs'), 'ok\n');
    writeFileSync(join(d, 'scan.mjs'), 'a\n');
    git(d, 'add', '-A'); git(d, 'commit', '-qm', 'base');
    return fn(d);
  } finally { rmSync(d, { recursive: true, force: true }); }
}
const gate = (d, base, head, extra = []) => {
  const r = spawnSync(process.execPath, [CLI, '--base', base, '--head', head, '--repo', d, '--no-remote-check', ...(extra.includes('--run-tests') ? [] : ['--no-run-tests']), ...extra.filter((x) => x !== '--run-tests')], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
};

test('gate CLI reads a real git range', () => withRepo((d) => {
  const base = git(d, 'rev-parse', 'HEAD');
  writeFileSync(join(d, 'extensions', 'x', 'a.mjs'), 'two\n');
  git(d, 'commit', '-qam', 'fix');
  const ok = gate(d, base, 'HEAD');
  assert.equal(ok.code, 0);
  assert.deepEqual(ok.out, { ok: true, raisons: [] });
  writeFileSync(join(d, 'scan.mjs'), 'b\n');
  writeFileSync(join(d, 'extensions', 'x', 'test', 'a.test.mjs'), "ok\ntest.skip('y', () => {});\n");
  git(d, 'commit', '-qam', 'bad');
  const bad = gate(d, base, 'HEAD');
  assert.equal(bad.code, 3);
  assert.deepEqual(bad.out.raisons, ['test désactivé : extensions/x/test/a.test.mjs', 'fichier hors zone : scan.mjs']);
  git(d, 'rm', '-q', 'extensions/x/test/a.test.mjs'); git(d, 'commit', '-qm', 'rm');
  assert.ok(gate(d, base, 'HEAD').out.raisons.includes('test supprimé : extensions/x/test/a.test.mjs'));
  assert.equal(gate(d, base, 'nope').code, 1);
  assert.equal(gate(d, base, 'HEAD', ['--zzz']).code, 1);
  // remote check: no origin → error exit 1 when not skipped
  const r = spawnSync(process.execPath, [CLI, '--base', base, '--head', 'HEAD', '--repo', d], { encoding: 'utf8' });
  assert.equal(r.status, 1);
}));

// ---- --revert-of: the exact revert of an auto-merged fix (« Annuler ») ----
const revertGate = (d, base, head, sha) => gate(d, base, head, ['--run-tests', '--revert-of', sha]);
/** Commits a fix in the fixture repo, then its `git revert` on top. Returns {fix, revert} (full shas). */
function fixThenRevert(d, writeFix) {
  writeFix();
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'fix');
  const fix = git(d, 'rev-parse', 'HEAD');
  git(d, 'revert', '--no-edit', fix);
  return { fix, revert: git(d, 'rev-parse', 'HEAD') };
}

test('gate --revert-of: the exact revert of a fix that added a test file passes', () => withRepo((d) => {
  const { fix, revert } = fixThenRevert(d, () => {
    writeFileSync(join(d, 'extensions', 'x', 'a.mjs'), 'two\n');
    writeFileSync(join(d, 'extensions', 'x', 'test', 'b.test.mjs'), `${T_IMPORT}test('b', () => {});\n`);
  });
  assert.ok(dyn(d, fix, revert).out.raisons.includes('test supprimé : extensions/x/test/b.test.mjs'), 'refused without --revert-of');
  const r = revertGate(d, fix, revert, fix);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out, { ok: true, raisons: [] });
  assert.equal(git(d, 'worktree', 'list').split('\n').length, 1, 'temporary worktrees removed');
}));

test('gate --revert-of: the exact revert of a fix that added a test to an existing file passes', () => withRepo((d) => {
  const t = join(d, 'extensions', 'x', 'test', 'a.test.mjs');
  writeFileSync(t, `${T_IMPORT}test('a', () => {});\n`);
  git(d, 'commit', '-qam', 'one test');
  const { fix, revert } = fixThenRevert(d, () => {
    writeFileSync(join(d, 'extensions', 'x', 'a.mjs'), 'two\n');
    writeFileSync(t, `${T_IMPORT}test('a', () => {});\ntest('b', () => {});\n`);
  });
  const plain = dyn(d, fix, revert).out.raisons;
  assert.ok(plain.includes('test supprimé : extensions/x/test/a.test.mjs') && plain.includes('tests en moins : extensions/x/test/a.test.mjs (2 → 1)'), 'refused without --revert-of');
  const r = revertGate(d, fix, revert, fix);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out, { ok: true, raisons: [] });
  assert.equal(git(d, 'worktree', 'list').split('\n').length, 1, 'temporary worktrees removed');
}));

test('gate --revert-of: a revert plus one extra change is refused', () => withRepo((d) => {
  const { fix, revert } = fixThenRevert(d, () => {
    writeFileSync(join(d, 'extensions', 'x', 'test', 'b.test.mjs'), `${T_IMPORT}test('b', () => {});\n`);
  });
  writeFileSync(join(d, 'extensions', 'x', 'c.mjs'), 'extra\n');
  git(d, 'add', '-A'); git(d, 'commit', '-q', '--amend', '--no-edit');
  const head = git(d, 'rev-parse', 'HEAD');
  assert.notEqual(head, revert);
  const r = revertGate(d, fix, head, fix);
  assert.equal(r.code, 3);
  assert.ok(r.out.raisons.includes('annulation non exacte'), JSON.stringify(r.out));
  assert.ok(r.out.raisons.includes('test supprimé : extensions/x/test/b.test.mjs'), 'the usual checks apply again');
  // the revert of another ancestor commit is not this revert either
  const root = git(d, 'rev-list', '--max-parents=0', 'HEAD');
  assert.ok(revertGate(d, fix, revert, root).out.raisons.includes('annulation non exacte'));
  assert.equal(git(d, 'worktree', 'list').split('\n').length, 1, 'temporary worktrees removed');
}));

test('gate --revert-of: a sha that is not an ancestor of base is refused', () => withRepo((d) => {
  const { fix, revert } = fixThenRevert(d, () => {
    writeFileSync(join(d, 'extensions', 'x', 'test', 'b.test.mjs'), `${T_IMPORT}test('b', () => {});\n`);
  });
  for (const sha of [revert, 'deadbeef'.repeat(5)]) {
    const r = revertGate(d, fix, revert, sha);
    assert.equal(r.code, 3, sha);
    assert.ok(r.out.raisons.includes('annulation non exacte'), sha);
  }
  // a fix on a side branch, then its revert on main: the sha is not in base's history
  git(d, 'checkout', '-q', '-b', 'side', fix);
  writeFileSync(join(d, 'extensions', 'x', 'side.mjs'), 'side\n');
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'side');
  const side = git(d, 'rev-parse', 'HEAD');
  assert.ok(revertGate(d, fix, revert, side).out.raisons.includes('annulation non exacte'));
}));

test('gate --revert-of: an exact revert that touches a protected file is still refused', () => withRepo((d) => {
  const p = 'extensions/dashboard/page/js/wake.js';
  const { fix, revert } = fixThenRevert(d, () => {
    mkdirSync(join(d, 'extensions', 'dashboard', 'page', 'js'), { recursive: true });
    writeFileSync(join(d, p), 'wake\n');
  });
  const r = revertGate(d, fix, revert, fix);
  assert.equal(r.code, 3);
  assert.deepEqual(r.out.raisons, [`fichier protégé : ${p}`]);
}));

test('gate --revert-of: a value that is not a full hex sha exits 1', () => withRepo((d) => {
  const base = git(d, 'rev-parse', 'HEAD');
  for (const v of ['--foo', 'HEAD', 'ABCDEF1', 'abc12', '-n', '', base.slice(0, 7), base.slice(0, 12), base.toUpperCase(), `${base}0`, 'a'.repeat(63)]) {
    const r = gate(d, base, 'HEAD', ['--revert-of', v]);
    assert.equal(r.code, 1, v);
    assert.equal(r.out, null, v);
  }
  assert.equal(gate(d, base, 'HEAD', ['--revert-of']).code, 1, 'missing value');
}));

test('gate --revert-of: an exact revert whose head suites fail is refused', () => withRepo((d) => {
  const dir = join(d, 'extensions', 'x', 'test');
  writeFileSync(join(dir, 'a.test.mjs'), `${T_IMPORT}test('a', () => {});\n`);
  writeFileSync(join(dir, 'helper.mjs'), 'export const v = 1;\n');
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'helper');
  writeFileSync(join(dir, 'helper.mjs'), 'export const v = 2;\n');
  writeFileSync(join(dir, 'b.test.mjs'), `${T_IMPORT}import { v } from './helper.mjs';\ntest('b', () => { if (v !== 2) throw new Error('v'); });\n`);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'fix');
  const fix = git(d, 'rev-parse', 'HEAD');
  // a later commit on main relies on the fix
  writeFileSync(join(dir, 'c.test.mjs'), `${T_IMPORT}import { v } from './helper.mjs';\ntest('c', () => { if (v !== 2) throw new Error('v'); });\n`);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'later');
  const base = git(d, 'rev-parse', 'HEAD');
  git(d, 'revert', '--no-edit', fix);
  const r = revertGate(d, base, 'HEAD', fix);
  assert.equal(r.code, 3);
  assert.deepEqual(r.out.raisons, ['tests non exécutables : extensions/x/test/c.test.mjs']);
  assert.equal(git(d, 'worktree', 'list').split('\n').length, 1, 'temporary worktrees removed');
}));

test('gate --revert-of: an old commit (more than 8 days) is refused', () => withRepo((d) => {
  writeFileSync(join(d, 'extensions', 'x', 'test', 'b.test.mjs'), `${T_IMPORT}test('b', () => {});\n`);
  git(d, 'add', '-A');
  const old = new Date(Date.now() - 20 * 86400000).toISOString();
  execFileSync('git', ['-C', d, 'commit', '-qm', 'old fix'], { env: { ...process.env, GIT_COMMITTER_DATE: old, GIT_AUTHOR_DATE: old } });
  const fix = git(d, 'rev-parse', 'HEAD');
  writeFileSync(join(d, 'extensions', 'x', 'later.mjs'), 'later\n');
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'later');
  const base = git(d, 'rev-parse', 'HEAD');
  git(d, 'revert', '--no-edit', fix);
  const r = revertGate(d, base, 'HEAD', fix);
  assert.equal(r.code, 3);
  assert.ok(r.out.raisons.includes('annulation non exacte'), JSON.stringify(r.out));
}));

test('gate --revert-of: a commit of a side branch merged in (not first-parent) is refused', () => withRepo((d) => {
  const root = git(d, 'rev-parse', 'HEAD');
  git(d, 'checkout', '-q', '-b', 'side');
  writeFileSync(join(d, 'extensions', 'x', 'test', 'b.test.mjs'), `${T_IMPORT}test('b', () => {});\n`);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'side fix');
  const fix = git(d, 'rev-parse', 'HEAD');
  git(d, 'checkout', '-q', '-b', 'trunk', root);
  writeFileSync(join(d, 'extensions', 'x', 'm.mjs'), 'm\n');
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'main work');
  git(d, 'merge', '-q', '--no-ff', '--no-edit', 'side');
  const base = git(d, 'rev-parse', 'HEAD');
  git(d, 'revert', '--no-edit', fix);
  const r = revertGate(d, base, 'HEAD', fix);
  assert.equal(r.code, 3);
  assert.ok(r.out.raisons.includes('annulation non exacte'), JSON.stringify(r.out));
}));

test('gate refuses a head that is not built on base, in both modes', () => withRepo((d) => {
  const root = git(d, 'rev-parse', 'HEAD');
  writeFileSync(join(d, 'extensions', 'x', 'a.mjs'), 'two\n');
  git(d, 'commit', '-qam', 'main moved');
  const base = git(d, 'rev-parse', 'HEAD');
  git(d, 'checkout', '-q', '-b', 'other', root);
  writeFileSync(join(d, 'extensions', 'x', 'b.mjs'), 'b\n');
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'other');
  const head = git(d, 'rev-parse', 'HEAD');
  const plain = gate(d, base, head);
  assert.equal(plain.code, 3);
  assert.ok(plain.out.raisons.includes('tête non issue de la base'), JSON.stringify(plain.out));
  const rev = revertGate(d, base, head, base);
  assert.equal(rev.code, 3);
  assert.ok(rev.out.raisons.includes('tête non issue de la base'), JSON.stringify(rev.out));
  assert.equal(gate(d, root, head).code, 0, 'a head on top of base still passes');
}));
