import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const names = ['clarify-issue', 'to-bdd', 'to-plan', 'implement', 'verify'];
const skillDir = name => join(root, 'packages', name, 'skills', name);
const read = path => readFileSync(path, 'utf8');

function render(name, file, values) {
  const template = read(join(skillDir(name), 'assets', file));
  const keys = [...new Set([...template.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]))];
  assert.deepEqual(keys.sort(), Object.keys(values).sort(), `${name}/${file} 的填入欄位必須完整`);
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key]).trimEnd();
}

test('五個 package 可獨立載入單一、僅限明確呼叫的 skill', () => {
  for (const name of names) {
    const pkg = join(root, 'packages', name);
    const manifest = JSON.parse(read(join(pkg, 'package.json')));
    assert.equal(manifest.name, name);
    assert.ok(manifest.keywords.includes('pi-package'));
    assert.deepEqual(manifest.pi, { skills: ['./skills'] });
    assert.deepEqual(readdirSync(join(pkg, 'skills')), [name]);
    assert.equal(manifest.dependencies, undefined, 'skill 不得依賴其他 package');
    assert.equal(existsSync(join(pkg, 'extensions')), false);
    const source = read(join(skillDir(name), 'SKILL.md'));
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(source)?.[1];
    assert.ok(frontmatter, `${name} 缺少 frontmatter`);
    assert.match(frontmatter, new RegExp(`^name: ${name}$`, 'm'));
    assert.match(frontmatter, /^disable-model-invocation: true$/m);
    const description = /^description: (.+)$/m.exec(frontmatter)?.[1];
    assert.ok(description?.length && description.length <= 1024);
    assert.match(source, /^## 輸入$/m);
    assert.match(source, /^## 完成與回報$/m);
    assert.match(source, /"status": "completed"/);
    assert.match(source, /blocked/);
    assert.match(source, /failed/);
    assert.match(read(join(pkg, 'README.md')), new RegExp(`/skill:${name} `));
  }
});

test('支援檔案只從各 skill 自身載入，沒有遺留 pi-tk 或工廠總控', () => {
  assert.equal(existsSync(join(root, 'packages', 'pi-tk')), false);
  for (const name of names) {
    const path = join(skillDir(name), 'SKILL.md');
    const source = read(path);
    const assets = [...source.matchAll(/\]\((assets\/[^)]+)\)/g)].map(match => match[1]);
    assert.ok(assets.length, `${name} 必須連結自己的產物範本`);
    for (const asset of assets) assert.ok(existsSync(join(dirname(path), asset)), `${name}: ${asset}`);
    assert.doesNotMatch(source, /ticket\.mjs|workflow\/|tk-scope|tk-gherkin|tk-plan/);
    assert.equal(existsSync(join(root, 'packages', name, 'scripts')), false);
  }
});

test('範本可透過原生 tk 交接：確認 issue、BDD 依賴、Plan、實作與驗證', t => {
  if (spawnSync('tk', ['help'], { encoding: 'utf8' }).status !== 0) {
    t.skip('需要 tk 在 PATH');
    return;
  }
  const cwd = mkdtempSync(join(tmpdir(), 'factory-skills-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (bin, args, input) => {
    const result = spawnSync(bin, args, {
      cwd, input, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, TICKETS_DIR: join(cwd, '.tickets') },
    });
    assert.equal(result.status, 0, `${bin} ${args.join(' ')}\n${result.stderr}`);
    return result.stdout.trimEnd();
  };
  const tk = (...args) => run('tk', args);
  const ready = id => tk('ready').split('\n').some(line => line.trim().split(/\s+/)[0] === id);
  run('git', ['init', '-q']);
  run('git', ['config', 'user.name', 'Skill test']);
  run('git', ['config', 'user.email', 'skills@example.org']);
  const issue = tk('create', '購物需求');
  const revision = '2026-01-01T00:00:00Z';
  const scope = {
    services: '訂單服務：建立訂單；購物車：提供已選商品',
    included: '建立訂單與提供收據', excluded: '付款、庫存預留', constraints: '沿用既有訂單介面',
  };
  const clarification = render('clarify-issue', 'clarification.md', {
    revision, goal: '讓顧客完成下單', current: '已有購物車，尚未建立訂單', ...scope,
    acceptance: '成功下單可取得收據；空購物車不可下單',
    decisions: '使用者確認不包含付款', evidence: '已查閱訂單與購物車介面',
  });
  tk('add-note', issue, clarification);
  assert.ok(tk('show', issue).includes(clarification));

  const scenarios = '  Scenario: 下單\n    Given 購物車有商品\n    When 顧客下單\n    Then 顧客取得訂單收據';
  const bddBody = render('to-bdd', 'bdd.md', {
    issue, revision, title: '顧客下單', value: '完成購買', ...scope,
    coverage: '購物需求中的建立訂單與收據', invest: '可獨立驗收一筆訂單，大小足以在一次實作完成', scenarios,
  });
  const bdd = tk('create', '顧客下單', '-t', 'task', '--tags', 'bdd', '--parent', issue, '-d', bddBody);
  const blocker = tk('create', '訂單前置成果', '-t', 'task', '--tags', 'bdd', '--parent', issue);
  tk('dep', bdd, blocker);
  const behavior = `\`\`\`gherkin\nFeature: 顧客下單\n${scenarios}\n\`\`\``;
  const planBody = render('to-plan', 'plan.md', {
    issue, bdd, revision, value: '完成購買', ...scope, behavior,
    steps: '1. 沿用訂單介面建立訂單\n2. 提供收據', rationale: '避免新增付款責任',
    checks: '| 下單 | 訂單公開介面 | node --test order.test.mjs | 取得收據 |',
  });
  const plan = tk('create', '下單計劃', '-t', 'task', '--tags', 'plan', '--parent', bdd, '-d', planBody);
  tk('dep', plan, blocker);
  assert.equal(ready(plan), false);
  tk('close', blocker);
  assert.equal(ready(plan), true, 'Plan 依賴 BDD 的阻擋票，不可依賴自己尚未完成的父 BDD');
  const brief = tk('show', plan);
  assert.match(brief, new RegExp(`^parent: ${bdd}$`, 'm'));
  assert.match(brief, /^tags: \[plan\]$/m);
  assert.ok(brief.includes(behavior));
  assert.ok(brief.includes(scope.excluded));
  assert.ok(brief.includes(planBody));

  tk('start', plan);
  const handoff = render('implement', 'handoff.md', {
    plan, base: run('git', ['rev-parse', 'HEAD']), changes: 'order.mjs、order.test.mjs',
    checks: 'node --test order.test.mjs：exit 0，1 passed', risks: '無已知剩餘缺口',
  });
  tk('add-note', plan, handoff);
  assert.match(tk('show', plan), /^status: in_progress$/m);
  const verification = render('verify', 'verification.md', {
    plan, bdd, scope: '變更均在訂單服務範圍內，未涉及付款',
    checks: '| 下單 | node --test order.test.mjs | exit 0，1 passed | 通過 |', verdict: 'completed：所有情境通過',
  });
  tk('add-note', plan, verification);
  tk('close', plan);
  tk('close', bdd);
  assert.ok(tk('show', plan).includes(handoff));
  assert.ok(tk('show', plan).includes(verification));
  assert.match(tk('show', plan), /^status: closed$/m);
  assert.match(tk('show', bdd), /^status: closed$/m);
  assert.match(tk('show', issue), /^status: open$/m, '不自動關閉人類 issue');
});
