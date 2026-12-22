import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CODE_PREFIX, decodeRecipe, encodeRecipe, findCode, normalizeCategories, normalizeRecipe, parseRecipeText, pick, PNG_KEYWORD, pngText, recipeFromImage, recipeInPng, renderPrompt, searchRecipes, shareText, slotsOf, withPngText } from '../lib/recipes.mjs';
import { COMMUNITY_MIRROR, COMMUNITY_URL, canonicalSource, createLibrary, parseRef, recipesFromIssues, repoSource, sourceKey } from '../lib/library.mjs';
import { repoSubmitUrl } from '../index.js';
import { PNG_2x3, sheetPng } from './fixtures.mjs';

const FIGURINE = {
  id: 'desk-figurine',
  title: { zh: '桌面手办', en: 'Desk figurine' },
  summary: { zh: '把照片做成手办', en: 'A photo as a figurine' },
  category: 'photo',
  tags: ['Figurine', '3d', 'figurine'],
  inputs: [{ name: 'photo', label: { zh: '照片', en: 'A photo' } }],
  slots: [
    { name: 'scene', label: { zh: '场景', en: 'Scene' }, default: 'a tidy desk' },
    { name: 'unused', label: 'never used', default: 'x' },
  ],
  prompt: 'Turn {{ subject }} in the photo into a figurine standing on {{scene}}; {{scene}} is lit softly.',
  params: { size: '1024x1536', quality: 'ultra', frames: 7 },
  source: { repo: 'someone/prompts', url: 'https://github.com/someone/prompts#case-1', license: 'MIT', author: '@someone' },
  sample: 'https://example.com/sample.png',
  extra: 'dropped',
};

test('a recipe is checked: its blanks come from the template, labels and defaults from its slots', () => {
  const r = normalizeRecipe(FIGURINE);
  assert.deepEqual(slotsOf(r.prompt), ['subject', 'scene']);
  assert.deepEqual(r.slots, [
    { name: 'subject', label: { en: 'subject' }, default: '' },
    { name: 'scene', label: { zh: '场景', en: 'Scene' }, default: 'a tidy desk' },
  ]);
  assert.deepEqual(r.tags, ['figurine', '3d']);
  assert.deepEqual(r.params, { size: '1024x1536' }, 'an unknown quality and a frame count outside the layouts are dropped');
  assert.equal(r.sample, undefined);
  assert.equal(r.extra, undefined);
  assert.deepEqual(r.inputs, [{ name: 'photo', label: { zh: '照片', en: 'A photo' } }]);
  assert.equal(r.source.license, 'MIT');

  assert.throws(() => normalizeRecipe({ title: 'x' }), /no prompt/);
  assert.throws(() => normalizeRecipe({ prompt: 'x' }), /no title/);
  assert.throws(() => normalizeRecipe([]), /object/);
  const many = Array.from({ length: 9 }, (_, i) => `{{s${i}}}`).join(' ');
  assert.throws(() => normalizeRecipe({ title: 't', prompt: many }), /at most 8 blanks/);

  // A plain string is filed under its language; the category falls back on what the recipe does.
  const plain = normalizeRecipe({ title: '黑板课堂', prompt: 'p', params: { frames: 4, frameMs: 5 }, cover: '../secret.png' });
  assert.deepEqual(plain.title, { zh: '黑板课堂' });
  assert.equal(plain.category, 'sticker');
  assert.deepEqual(plain.params, { frames: 4, frameMs: 40 });
  assert.equal(plain.cover, undefined, 'a cover path may not climb out of its source');
  assert.equal(plain.id, '', 'no id to be had from a Chinese title');
  assert.equal(normalizeRecipe({ title: 'Swiss Grid Poster!', prompt: 'p' }).id, 'swiss-grid-poster');

  // A category that is not one of the built-in ones is kept, as a lowercase slug of up to 32
  // characters; what is no slug falls back on what the recipe does, as before.
  const filed = (category, more = {}) => normalizeRecipe({ title: 't', prompt: 'p', category, ...more }).category;
  assert.equal(filed('portrait'), 'portrait');
  assert.equal(filed(' Fine-Art '), 'fine-art');
  assert.equal(filed('3d'), '3d');
  assert.equal(filed('x'.repeat(32)), 'x'.repeat(32));
  assert.equal(filed('x'.repeat(33)), 'illustration');
  assert.equal(filed('two words'), 'illustration');
  assert.equal(filed('人像'), 'illustration');
  assert.equal(filed('-dash'), 'illustration');
  assert.equal(filed(null, { inputs: ['a photo'] }), 'photo');
  assert.equal(pick(plain.title, 'en'), '黑板课堂');
  assert.equal(pick({ zh: '中', en: 'en' }, 'zh-CN'), '中');
});

test('a template is filled with the values given, then the defaults, then the blank\'s name', () => {
  const r = normalizeRecipe(FIGURINE);
  assert.equal(renderPrompt(r, {}), 'Turn subject in the photo into a figurine standing on a tidy desk; a tidy desk is lit softly.');
  assert.equal(
    renderPrompt(r, { subject: 'the cat', scene: '  a bookshelf ' }, 'make it glossy'),
    'Turn the cat in the photo into a figurine standing on a bookshelf; a bookshelf is lit softly.\n\nAdditional direction: make it glossy',
  );
});

test('a recipe code carries the recipe, and is found inside a whole message', () => {
  const r = normalizeRecipe({ ...FIGURINE, cover: 'https://example.com/c.webp', stats: { votes: 3 }, issue: 7 });
  const code = encodeRecipe(r);
  assert.ok(code.startsWith(CODE_PREFIX));
  assert.match(code, /^dshimg1\.[A-Za-z0-9_-]+$/);
  const text = shareText(r, 'zh', code);
  assert.match(text, /【DSH Images 玩法】桌面手办/);
  assert.equal(findCode(`看看这个\n${text}\n好玩`), code);
  const back = decodeRecipe(text);
  assert.equal(back.prompt, r.prompt);
  assert.equal(back.cover, 'https://example.com/c.webp');
  assert.equal(back.stats, undefined, 'votes stay with the source');
  assert.equal(back.issue, undefined);
  assert.deepEqual(parseRecipeText(code), back);

  assert.throws(() => decodeRecipe('no code here'), /no recipe code/);
  assert.throws(() => decodeRecipe(`${code.slice(0, 30)}`), /damaged or cut off/);
  // The recipe's JSON is taken too, bare or fenced.
  assert.equal(parseRecipeText(JSON.stringify(FIGURINE)).id, 'desk-figurine');
  assert.equal(parseRecipeText('```json\n' + JSON.stringify({ recipe: FIGURINE }) + '\n```').id, 'desk-figurine');
  assert.throws(() => parseRecipeText('{nope'), /does not parse/);
});

test('a PNG carries its recipe in a text chunk, and still decodes as the same picture', async () => {
  const png = await sheetPng(2, 2);
  const r = normalizeRecipe(FIGURINE);
  const tagged = withPngText(png, PNG_KEYWORD, encodeRecipe(r));
  assert.ok(tagged.length > png.length);
  assert.equal(recipeInPng(tagged).prompt, r.prompt);
  // Setting it again replaces the chunk rather than adding a second.
  const again = withPngText(tagged, PNG_KEYWORD, encodeRecipe({ ...r, prompt: 'changed' }));
  assert.equal(recipeInPng(again).prompt, 'changed');
  assert.equal([...pngText(again).keys()].filter((k) => k === PNG_KEYWORD).length, 1);
  const { decodePng } = await import('../lib/animate.mjs');
  const a = decodePng(png);
  const b = decodePng(again);
  assert.equal(b.width, a.width);
  assert.ok(Buffer.from(b.data).equals(Buffer.from(a.data)), 'the pixels are untouched');
  assert.equal(recipeInPng(png), null);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  assert.equal(withPngText(jpeg, PNG_KEYWORD, 'x'), jpeg);
});

test('a gallery picture stands for its own recipe, braces and all', () => {
  const r = recipeFromImage({ id: 'mw8-ab', prompt: 'A poster titled {{NIGHT}}, flat style', size: '1536x1024', inputs: 2, animation: { frames: 9, delayMs: 120 }, quality: 'high' });
  assert.equal(r.id, 'image-mw8-ab');
  assert.deepEqual(r.slots, [], 'braces in a prompt do not become blanks');
  assert.equal(renderPrompt(r), 'A poster titled { {NIGHT} }, flat style');
  assert.equal(r.title.en, 'A poster titled { {NIGHT} }');
  assert.equal(r.inputs.length, 2);
  assert.equal(r.category, 'sticker');
  assert.deepEqual(r.params, { size: '1536x1024', frames: 9, frameMs: 120, quality: 'high' });
  assert.equal(recipeFromImage({ id: 'x', prompt: '日系手帐风格的信息图，奶油白纸背景' }).title.zh, '日系手帐风格的信息图');
  assert.equal(recipeFromImage({ id: 'y', prompt: 'Create a literary magazine cover about a morning in 杭州. Use…' }).title.en, 'Create a literary magazine cover about');
});

test('search finds every term, the title first', () => {
  const list = [
    normalizeRecipe({ id: 'a', title: 'Poster', summary: 'a magazine look', prompt: 'p' }),
    normalizeRecipe({ id: 'b', title: 'Magazine cover', prompt: 'p' }),
    normalizeRecipe({ id: 'c', title: { zh: '手绘图解' }, tags: ['sketch'], prompt: 'hand-drawn magazine' }),
  ];
  assert.deepEqual(searchRecipes(list, 'magazine').map((r) => r.id), ['b', 'a', 'c']);
  assert.deepEqual(searchRecipes(list, '手绘').map((r) => r.id), ['c']);
  assert.deepEqual(searchRecipes(list, 'magazine sketch').map((r) => r.id), ['c']);
  assert.equal(searchRecipes(list, '').length, 3);
});

// --- the library ---------------------------------------------------------------------

function fixtureDirs() {
  const dir = mkdtempSync(join(tmpdir(), 'images-lib-'));
  const builtinDir = join(dir, 'pkg-recipes');
  mkdirSync(join(builtinDir, 'covers'), { recursive: true });
  writeFileSync(
    join(builtinDir, 'builtin.json'),
    JSON.stringify({ format: 1, recipes: [FIGURINE, { id: 'broken' }, { ...FIGURINE, title: 'dup' }, { id: 'chalk', title: 'Chalk', prompt: 'chalk {{topic}}', slots: [{ name: 'topic', default: 'tides' }] }] }),
  );
  writeFileSync(join(builtinDir, 'covers', 'desk-figurine.webp'), Buffer.from('RIFF0000WEBPVP8 ', 'latin1'));
  return { dir, builtinDir };
}

/** A web of community indexes: `routes` maps a URL to a body, a status, or a function. */
function web(routes) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    const hit = routes[String(url)];
    const value = typeof hit === 'function' ? hit() : hit;
    if (value === undefined || typeof value === 'number') return { ok: false, status: value ?? 404, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(0) };
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
    return { ok: true, status: 200, headers: new Map(), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  };
  return { fetch, calls };
}

const INDEX = {
  format: 1,
  title: { zh: '社区', en: 'Community' },
  repo: 'kadaliao/dsh-images-recipes',
  recipes: [
    { id: 'riso', title: 'Risograph', prompt: 'riso {{subject}}', cover: 'covers/riso.png', author: 'github:ana', issue: 12, stats: { votes: 9, works: 2 } },
    { id: 'bad', title: 'No prompt' },
    { id: 'abs', title: 'Absolute', prompt: 'p', cover: 'https://cdn.example.com/abs.png' },
  ],
};

test('the library joins built-in, own and community recipes under refs', async () => {
  const { dir, builtinDir } = fixtureDirs();
  let now = 1_000_000;
  const net = web({ [COMMUNITY_URL]: 503, [COMMUNITY_MIRROR]: INDEX, 'https://cdn.jsdelivr.net/gh/kadaliao/dsh-images-recipes@main/covers/riso.png': Buffer.from(PNG_2x3) });
  const store = { get: (id) => (id === 'pic1' ? { id: 'pic1', prompt: 'a lighthouse at night', size: '1024x1024', file: join(dir, 'pic1.png'), mediaType: 'image/png' } : undefined) };
  writeFileSync(join(dir, 'pic1.png'), PNG_2x3);
  const lib = createLibrary({ dir, builtinDir, store, fetch: net.fetch, now: () => now });

  await lib.ensure(5000);
  // GitHub was down; the mirror answered, and covers resolve against the mirror.
  assert.deepEqual(net.calls.slice(0, 2), [COMMUNITY_URL, COMMUNITY_MIRROR]);
  const refs = lib.all().map((r) => r.ref);
  assert.deepEqual(refs, ['builtin:desk-figurine', 'builtin:chalk', 'community:riso', 'community:abs']);
  const riso = lib.get('community:riso');
  assert.equal(riso.cover, 'https://cdn.jsdelivr.net/gh/kadaliao/dsh-images-recipes@main/covers/riso.png');
  assert.equal(riso.repo, 'kadaliao/dsh-images-recipes');
  assert.deepEqual(riso.stats, { votes: 9, works: 2 });
  const community = lib.sources().find((s) => s.key === 'community');
  assert.equal(community.count, 2);
  assert.deepEqual(community.title, { zh: '社区', en: 'Community' });

  // Covers: the built-in file, a community one downloaded once and kept, a picture's own file.
  assert.equal((await lib.coverOf('builtin:desk-figurine')).mediaType, 'image/webp');
  assert.equal(await lib.coverOf('builtin:chalk'), null);
  const first = await lib.coverOf('community:riso');
  assert.equal(first.mediaType, 'image/png');
  const fetchedBefore = net.calls.length;
  assert.deepEqual(await lib.coverOf('community:riso'), first);
  assert.equal(net.calls.length, fetchedBefore, 'a kept cover is not fetched again');
  assert.equal(await lib.coverOf('community:abs'), null, 'a cover that cannot be fetched is none');
  assert.equal((await lib.coverOf('image:pic1')).file, join(dir, 'pic1.png'));

  // A picture's own recipe.
  assert.equal(lib.get('image:pic1').prompt, 'a lighthouse at night');
  assert.equal(lib.get('image:nope'), undefined);
  assert.equal(lib.get('nonsense'), undefined);
  assert.deepEqual(parseRef('mine:a-b'), { source: 'mine', id: 'a-b' });

  // A fresh cache is not fetched again within the week; a forced refresh is.
  const before = net.calls.length;
  now += 3_600_000;
  await lib.ensure(5000);
  assert.equal(net.calls.length, before);
  await lib.refresh();
  assert.ok(net.calls.length > before);

  // A second process reads the cache without fetching.
  const cold = createLibrary({ dir, builtinDir, store, fetch: async () => assert.fail('no fetch'), now: () => now });
  await cold.ensure(10);
  assert.equal(cold.get('community:riso').title.en, 'Risograph');
});

test('the user\'s own recipes are saved, renamed apart, edited, covered once and removed', () => {
  const { dir, builtinDir } = fixtureDirs();
  const net = web({});
  const lib = createLibrary({ dir, builtinDir, fetch: net.fetch, now: () => 5 });
  const cover = join(dir, 'cover.png');
  writeFileSync(cover, PNG_2x3);

  const a = lib.saveMine({ ...FIGURINE, stats: { votes: 3 }, issue: 4 });
  assert.equal(a.ref, 'mine:desk-figurine');
  assert.equal(a.stats, undefined);
  const b = lib.saveMine(FIGURINE, { cover: { file: cover, mediaType: 'image/png' } });
  assert.equal(b.ref, 'mine:desk-figurine-2');
  assert.ok(existsSync(b.coverFile));
  const c = lib.saveMine({ title: '黑板', prompt: 'p' });
  assert.match(c.id, /^r-/);

  const edited = lib.updateMine('desk-figurine', { title: { en: 'Figure' }, prompt: 'new {{thing}}' });
  assert.equal(edited.title.en, 'Figure');
  assert.deepEqual(edited.slots.map((s) => s.name), ['thing']);
  assert.equal(lib.updateMine('nope', {}), undefined);
  assert.throws(() => lib.updateMine('desk-figurine', { prompt: '' }), /no prompt/);

  // A first picture covers a bare recipe; a covered one keeps its cover.
  assert.equal(lib.coverMineIfBare('desk-figurine', { file: cover, mediaType: 'image/png' }), true);
  assert.equal(lib.coverMineIfBare('desk-figurine', { file: cover, mediaType: 'image/png' }), false);
  assert.ok(lib.get('mine:desk-figurine').coverFile.endsWith('desk-figurine.png'));

  // Another library on the same folder sees the same recipes.
  const again = createLibrary({ dir, builtinDir, fetch: net.fetch });
  assert.deepEqual(
    again.all().filter((r) => r.origin === 'mine').map((r) => r.ref),
    ['mine:desk-figurine', 'mine:desk-figurine-2', `mine:${c.id}`],
  );
  assert.equal(lib.removeMine('desk-figurine-2'), true);
  assert.equal(existsSync(b.coverFile), false);
  assert.equal(lib.removeMine('desk-figurine-2'), false);
  assert.equal(JSON.parse(readFileSync(join(dir, 'recipes', 'mine.json'), 'utf8')).recipes.length, 2);
});

test('sources can be changed; an unreachable one says why and is not hammered', async () => {
  const { dir, builtinDir } = fixtureDirs();
  let now = 10;
  const extra = 'https://team.example.com/recipes/index.json';
  const net = web({ [COMMUNITY_URL]: INDEX, [extra]: 500 });
  const lib = createLibrary({ dir, builtinDir, fetch: net.fetch, now: () => now });
  lib.setSources([COMMUNITY_URL, extra, 'http://insecure.example.com/x.json', extra]);
  assert.deepEqual(lib.sourceUrls(), [COMMUNITY_URL, extra]);
  await lib.ensure(5000);
  const team = lib.sources().find((s) => s.url === extra);
  assert.equal(team.key, sourceKey(extra));
  assert.match(team.key, /^s[0-9a-f]{8}$/);
  assert.equal(team.error, '500');
  const calls = net.calls.length;
  now += 60_000;
  await lib.ensure(5000);
  assert.equal(net.calls.length, calls, 'a failed source rests an hour');
  lib.setSources([]);
  assert.deepEqual(lib.all().map((r) => r.origin), ['builtin', 'builtin']);
});

test('a repository link is a source of its own: its open issues are the recipes', async () => {
  assert.deepEqual(repoSource('https://GHE.example.com/team/recipes.git/'), { url: 'https://ghe.example.com/team/recipes', host: 'ghe.example.com', owner: 'team', name: 'recipes', api: 'https://ghe.example.com/api/v3' });
  assert.equal(repoSource('https://github.com/a/b/issues').api, 'https://api.github.com');
  for (const url of [COMMUNITY_URL, COMMUNITY_MIRROR, 'https://team.example.com/recipes/index.json', 'https://ghe.example.com/team', 'https://ghe.example.com/team/recipes/blob/main/x', 'http://ghe.example.com/team/recipes', 'https://ghe.example.com/team/recipes?tab=issues']) {
    assert.equal(repoSource(url), null, url);
  }
  assert.equal(canonicalSource(' https://ghe.example.com/team/recipes/issues '), 'https://ghe.example.com/team/recipes');
  assert.equal(canonicalSource('http://x.example.com/a/b'), '');

  const { dir, builtinDir } = fixtureDirs();
  let now = 1_000_000;
  const home = 'https://ghe.example.com/team/recipes';
  const api = 'https://ghe.example.com/api/v3/repos/team/recipes';
  assert.match(new URL(repoSubmitUrl(FIGURINE, 'zh', home)).searchParams.get('body'), /把一张用这个玩法画的图拖到下面这行/);
  const share = new URL(repoSubmitUrl(FIGURINE, 'zh', home, { cover: true }));
  assert.match(share.searchParams.get('body'), /按 ⌘V（Windows 用 Ctrl\+V）粘贴封面/);
  assert.equal(share.origin + share.pathname, `${home}/issues/new`);
  assert.equal(share.searchParams.get('title'), '[玩法] 桌面手办');
  const attachment = 'https://ghe.example.com/user-attachments/assets/0b7e-cover';
  // The body the share link fills in, once a cover was dropped into it.
  const shared = share.searchParams.get('body').replace(/(### 封面 · Cover\n\n<!--[^>]*-->\n)/, `$1<img width="512" alt="x" src="${attachment}" />`);
  assert.ok(shared.includes(attachment));
  const issue = (number, body, extra = {}) => ({ number, body, user: { login: `u${number}` }, comments: 1, reactions: { '+1': number }, created_at: '2026-11-27T00:00:00Z', updated_at: '2026-11-27T01:00:00Z', ...extra });
  let issues = [
    issue(7, shared),
    issue(3, `### 配方 · Recipe\n\n${encodeRecipe(FIGURINE)}`, { comments: 0, reactions: { '+1': 0 } }),
    issue(9, 'Just a question, no recipe.'),
    issue(10, `look ${encodeRecipe(FIGURINE)}`, { pull_request: { url: 'x' } }),
    issue(11, `![elsewhere](https://evil.example.net/pixel.png)\n\n\`\`\`json\n${JSON.stringify({ title: 'Chalk', prompt: 'chalk {{topic}}' })}\n\`\`\``),
    issue(12, `### 配方 · Recipe\n\ndshimg1.broken-code-here`),
  ];
  const net = web({ [api]: { description: '反垃圾组的玩法', has_issues: true }, [`${api}/issues?state=open&per_page=100&page=1`]: () => issues, [attachment]: Buffer.from(PNG_2x3) });
  const lib = createLibrary({ dir, builtinDir, fetch: net.fetch, now: () => now });
  lib.setSources([COMMUNITY_URL, `${home}/issues`]);
  assert.deepEqual(lib.sourceUrls(), [COMMUNITY_URL, home]);
  await lib.ensure(5000);

  const key = sourceKey(home);
  const team = lib.sources().find((s) => s.key === key);
  assert.deepEqual(team.title, { zh: '反垃圾组的玩法', en: '反垃圾组的玩法' });
  assert.equal(team.home, home);
  assert.equal(team.issues, 'open');
  assert.equal(team.count, 3);
  assert.equal(lib.sources().find((s) => s.key === 'community').issues, 'reviewed');
  // Oldest first, each named with its issue's number; a pull request or a broken code is left out.
  const got = lib.all().filter((r) => r.origin === key);
  assert.deepEqual(got.map((r) => r.ref), [`${key}:desk-figurine-3`, `${key}:desk-figurine-7`, `${key}:chalk-11`]);
  const [first, second, chalk] = got;
  assert.equal(first.author, 'github:u3');
  assert.equal(first.stats, undefined);
  assert.equal(first.issueUrl, `${home}/issues/3`);
  assert.deepEqual(second.stats, { votes: 7, works: 1 });
  assert.equal(second.cover, attachment);
  assert.equal(chalk.cover, undefined, 'a picture on another server is not a cover');
  assert.equal((await lib.coverOf(second.ref)).mediaType, 'image/png');

  // A new issue shows within ten minutes, waited for when the Recipes tab opens.
  issues = [...issues, issue(13, `### 配方 · Recipe\n\n${encodeRecipe({ title: 'Ink', prompt: 'ink wash {{scene}}' })}`)];
  now += 5 * 60_000;
  await lib.ensure(5000);
  assert.equal(lib.sources().find((s) => s.key === key).count, 3);
  now += 6 * 60_000;
  await lib.ensure(5000);
  assert.equal(lib.sources().find((s) => s.key === key).count, 4);
  // Closing an issue takes its recipe down; the others keep their refs.
  issues = issues.filter((i) => i.number !== 3);
  await lib.refresh();
  assert.equal(lib.get(`${key}:desk-figurine-3`), undefined);
  assert.equal(lib.get(`${key}:desk-figurine-7`).issue, 7);
});

test('a recipe shared without its cover is pointed out, with the cover to paste', async () => {
  const { dir, builtinDir } = fixtureDirs();
  const home = 'https://ghe.example.com/team/recipes';
  const api = 'https://ghe.example.com/api/v3/repos/team/recipes';
  const attachment = 'https://ghe.example.com/user-attachments/assets/0b7e-cover';
  const cover = join(dir, 'cover.png');
  writeFileSync(cover, PNG_2x3);
  let issues = [];
  const net = web({ [api]: { has_issues: true }, [`${api}/issues?state=open&per_page=100&page=1`]: () => issues });
  const store = { get: (id) => (id === 'p1' ? { id: 'p1', file: cover, mediaType: 'image/png', prompt: 'a lighthouse at dusk' } : undefined) };
  const lib = createLibrary({ dir, builtinDir, store, fetch: net.fetch, now: () => 1_000_000 });
  lib.setSources([home]);
  const key = sourceKey(home);
  const neon = lib.saveMine({ title: 'Neon sign', prompt: 'a neon sign reading {{word}}' }, { cover: { file: cover, mediaType: 'image/png' } });
  const bare = lib.saveMine({ title: 'Ink', prompt: 'ink wash {{scene}}' });
  lib.noteShared(lib.get(neon.ref), [key]);
  lib.noteShared(lib.get(bare.ref), [key]);
  lib.noteShared(lib.get('image:p1'), ['s-elsewhere']);
  const issue = (number, recipe, body = '') => ({ number, body: `${body}\n\n### 配方 · Recipe\n\n${encodeRecipe(recipe)}`, user: { login: 'me' }, created_at: '2026-11-27T00:00:00Z' });
  issues = [
    issue(5, lib.get(neon.ref)),
    issue(6, lib.get(neon.ref), `<img src="${attachment}" />`),
    issue(7, lib.get(bare.ref)),
    issue(8, lib.get('image:p1')),
    issue(9, { title: 'Chalk', prompt: 'chalk {{topic}}' }),
  ];
  await lib.refresh();
  const from = () => Object.fromEntries(lib.all().filter((r) => r.origin === key).map((r) => [r.issue, r.coverFrom ?? null]));
  // Only the user's own share that went up bare, and only when they have its cover.
  assert.deepEqual(from(), { 5: neon.ref, 6: null, 7: null, 8: null, 9: null });
  // Another library on the same folder remembers the share; a picture shared there counts too.
  const again = createLibrary({ dir, builtinDir, store, fetch: net.fetch, now: () => 1_000_000 });
  again.noteShared(again.get('image:p1'), [key]);
  assert.equal(JSON.parse(readFileSync(join(dir, 'recipes', 'shared.json'), 'utf8')).shares.find((s) => s.ref === 'image:p1').sources.join(), `s-elsewhere,${key}`);
  assert.deepEqual(Object.fromEntries(again.all().filter((r) => r.origin === key).map((r) => [r.issue, r.coverFrom ?? null])), { 5: neon.ref, 6: null, 7: null, 8: 'image:p1', 9: null });
  // A cover that drops out of the issue, or out of the user's copy, ends it.
  lib.removeMine(neon.id);
  assert.equal(from()[5], null);
});

test('a repository that cannot be read says why, and rests until it is due again', async () => {
  const { dir, builtinDir } = fixtureDirs();
  let now = 1_000_000;
  const net = web({ 'https://api.github.com/repos/a/gone': 404, 'https://ghe.example.com/api/v3/repos/team/quiet': { has_issues: false } });
  const lib = createLibrary({ dir, builtinDir, fetch: net.fetch, now: () => now });
  lib.setSources(['https://github.com/a/gone', 'https://ghe.example.com/team/quiet']);
  await lib.ensure(5000);
  const [gone, quiet] = lib.sources().filter((s) => s.kind === 'remote');
  assert.equal(gone.error, 'no such public repository');
  assert.equal(quiet.error, 'issues are turned off in this repository');
  const calls = net.calls.length;
  now += 9 * 60_000;
  await lib.ensure(5000);
  assert.equal(net.calls.length, calls);
  now += 2 * 60_000;
  await lib.ensure(5000);
  assert.deepEqual(net.calls.slice(calls), ['https://ghe.example.com/api/v3/repos/team/quiet'], 'the server repository is asked again after ten minutes, github.com after an hour');
  assert.equal(recipesFromIssues('nonsense', 'x').length, 0);
});

test('an index\'s own categories are checked: a slug that is not built in, a label, three hex colors', () => {
  const declared = normalizeCategories([
    { key: 'Portrait', label: { zh: '人像摄影', en: 'Portrait' }, tint: ['#FFB88C', '#de6262', '#ffffff'] },
    { key: 'anime', label: '动漫二次元' },
    { key: 'ui', tint: ['#000000', '#111111', '#ffffff'] },
    { key: 'food', label: { en: 'Food & drink' }, tint: ['red', '#111111', '#ffffff'] },
    { key: 'nature', label: { en: 'Nature' }, tint: ['#000000', '#111111;background:url(x)', '#ffffff'] },
    { key: 'photo', label: { en: 'Mine now' } },
    { key: 'portrait', label: { en: 'Again' } },
    { key: 'two words', label: { en: 'No' } },
    'lifestyle',
    null,
  ]);
  assert.deepEqual(declared, [
    { key: 'portrait', label: { zh: '人像摄影', en: 'Portrait' }, tint: ['#ffb88c', '#de6262', '#ffffff'] },
    { key: 'anime', label: { zh: '动漫二次元' } },
    { key: 'ui', tint: ['#000000', '#111111', '#ffffff'] },
    { key: 'food', label: { en: 'Food & drink' } },
    { key: 'nature', label: { en: 'Nature' } },
  ]);
  assert.deepEqual(normalizeCategories(undefined), []);
  assert.deepEqual(normalizeCategories({ key: 'x' }), []);
  assert.equal(normalizeCategories(Array.from({ length: 40 }, (_, i) => ({ key: `c${i}` }))).length, 32);
});
