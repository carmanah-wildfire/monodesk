// Tests for podcasts.js, with a fake podcast library, fake claude.ai and Notion pages, fake ElevenLabs and a fake
// spawn (no real Claude run). Run: node test/podcasts.test.js
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPodcasts } = require('../podcasts');
const F = require('./podcast-fakes');

const SECRET = 'test-secret-0123456789abcdef';
const AUDIO = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));

/* ---------- a fake podcast library (serve.py's contract) ---------- */
function fakeLibrary() {
  const lib = { episodes: [
    { id: '2026-12-01-garden-plan', title: 'Garden plan', minutes: 12, created: '2026-12-01', bytes: AUDIO.length, pos: 0, played: false, at: 0 },
    { id: '../../etc/passwd', title: 'Bad id', minutes: 1, created: '', bytes: 1 },
  ], seen: [], posts: [] };
  lib.server = http.createServer((req, res) => {
    lib.seen.push({ url: req.url, secret: req.headers['x-relay-secret'], client: req.headers['x-dk-client'], range: req.headers.range });
    if (req.headers['x-relay-secret'] !== SECRET) { res.writeHead(401); return res.end('{"error":"unauthorized"}'); }
    if (req.url === '/episodes') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ now: 1765000000, episodes: lib.episodes })); }
    if (req.url === '/state' && req.method === 'POST') {
      let b = ''; req.on('data', (c) => { b += c; });
      return req.on('end', () => {
        const j = JSON.parse(b); lib.posts.push(j);
        const states = {}; for (const it of j.items) states[it.id] = { pos: it.pos, played: it.played, at: it.at };
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ now: 1765000000, states }));
      });
    }
    const a = /^\/audio\/(.+)$/.exec(req.url);
    if (a && decodeURIComponent(a[1]) === '2026-12-01-garden-plan') {
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (!m) { res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': AUDIO.length, 'Accept-Ranges': 'bytes' }); return res.end(AUDIO); }
      const start = m[1] === '' ? AUDIO.length - +m[2] : +m[1], end = m[1] === '' || m[2] === '' ? AUDIO.length - 1 : Math.min(+m[2], AUDIO.length - 1);
      if (start >= AUDIO.length || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${AUDIO.length}` }); return res.end(); }
      res.writeHead(206, { 'Content-Type': 'audio/mpeg', 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${AUDIO.length}`, 'Accept-Ranges': 'bytes' });
      return res.end(AUDIO.subarray(start, end + 1));
    }
    res.writeHead(404); res.end('{"error":"not found"}');
  });
  return new Promise((r) => lib.server.listen(0, '127.0.0.1', () => { lib.url = `http://127.0.0.1:${lib.server.address().port}`; r(lib); }));
}

/* ---------- the module behind a bridge-like server (same X-Monodesk rule for writes) ---------- */
async function setup(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'podcasts-test-'));
  const clock = { t: Date.UTC(2026, 11, 15, 12) };
  const conf = { podcastLibrary: '', podcastWorkDir: path.join(dir, 'work'), podcastSources: path.join(dir, 'sources'), podcastVoices: [F.V.pod1, F.V.pod2, 'bad id!'], ...over.config };
  fs.mkdirSync(conf.podcastWorkDir, { recursive: true });
  const spawn = F.fakeSpawn();
  const d = {
    config: () => conf, userData: dir, log: () => {}, now: () => clock.t, pollMs: 50,
    getSecret: (name) => (name === 'WATCH_RELAY_SECRET' ? (over.secret ?? SECRET) : ''),
    isAlive: () => false,
    xi: F.fakeXi(), xiVoices: F.fakeXiVoices, spawn,
    runClaude: F.fakePage(F.claudeRoute(over.claude)), runNotion: F.fakePage(F.notionRoute(over.notion)),
    readSource: async (kind, id) => ({ title: 'Bread baking', messages: [{ role: 'user', text: 'How long to proof?' }, { role: 'assistant', text: 'About four hours.' }] }),
    ...over.deps,
  };
  const pods = createPodcasts(d);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method !== 'GET' && req.headers['x-monodesk'] !== '1') { res.writeHead(403); return res.end('{"error":"Forbidden"}'); }
    pods.handle(req, res, url);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, { method, headers: { ...(method !== 'GET' ? { 'X-Monodesk': '1', 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, headers: r.headers, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  return { dir, conf, clock, spawn, pods, d, call, close: () => { pods.stop(); server.close(); } };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('disabled: only GET /api/podcasts answers, with enabled:false', async () => {
  const t = await setup();
  try {
    assert.deepStrictEqual((await t.call('GET', '/api/podcasts')).body, { enabled: false });
    for (const [m, p] of [['GET', '/api/podcasts/search?q=x'], ['GET', '/api/podcasts/voices'], ['GET', '/api/podcasts/audio/2026-12-01-garden-plan'], ['POST', '/api/podcasts/state'], ['POST', '/api/podcasts/make'], ['POST', '/api/podcasts/jobs/abcdefgh12/dismiss']]) {
      assert.strictEqual((await t.call(m, p, m === 'POST' ? {} : undefined)).status, 404, p);
    }
  } finally { t.close(); }
});

test('library not running: up:false with a sentence, quickly', async () => {
  const t = await setup({ config: { podcastLibrary: 'http://127.0.0.1:1' } });
  try {
    const t0 = Date.now();
    const r = await t.call('GET', '/api/podcasts');
    assert.ok(Date.now() - t0 < 5000);
    assert.strictEqual(r.body.enabled, true); assert.strictEqual(r.body.up, false);
    assert.match(r.body.error, /isn’t running/); assert.deepStrictEqual(r.body.episodes, []);
    assert.strictEqual((await t.call('GET', '/api/podcasts/audio/2026-12-01-garden-plan')).status, 503);
    assert.strictEqual((await t.call('POST', '/api/podcasts/state', { items: [] })).status, 503);
  } finally { t.close(); }
});

test('library that never answers: up:false within the timeout', async () => {
  const hang = http.createServer(() => {}); // takes the connection, never replies
  await new Promise((r) => hang.listen(0, '127.0.0.1', r));
  const t = await setup({ config: { podcastLibrary: `http://127.0.0.1:${hang.address().port}` } });
  try {
    const t0 = Date.now();
    const r = await t.call('GET', '/api/podcasts');
    assert.strictEqual(r.body.up, false); assert.ok(Date.now() - t0 < 6000);
    const t1 = Date.now();
    assert.strictEqual((await t.call('GET', '/api/podcasts/audio/2026-12-01-garden-plan')).status, 503); assert.ok(Date.now() - t1 < 6000);
  } finally { t.close(); hang.closeAllConnections?.(); hang.close(); }
});

test('no secret: up:false and the library is never asked', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url }, secret: '' });
  try {
    const r = await t.call('GET', '/api/podcasts');
    assert.strictEqual(r.body.up, false); assert.match(r.body.error, /secret/); assert.strictEqual(lib.seen.length, 0);
  } finally { t.close(); lib.server.close(); }
});

test('wrong secret: up:false', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url }, secret: 'wrong-secret-wrong-secret' });
  try { const r = await t.call('GET', '/api/podcasts'); assert.strictEqual(r.body.up, false); assert.match(r.body.error, /secret/); } finally { t.close(); lib.server.close(); }
});

test('library: episodes listed, headers sent, bad ids dropped', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url } });
  try {
    const r = await t.call('GET', '/api/podcasts');
    assert.strictEqual(r.body.up, true); assert.strictEqual(r.body.now, 1765000000);
    assert.deepStrictEqual(r.body.episodes.map((e) => e.id), ['2026-12-01-garden-plan']);
    assert.deepStrictEqual(Object.keys(r.body.episodes[0]).sort(), ['at', 'bytes', 'created', 'id', 'minutes', 'played', 'pos', 'title']);
    assert.deepStrictEqual(r.body.jobs, []);
    assert.strictEqual(lib.seen[0].secret, SECRET); assert.strictEqual(lib.seen[0].client, 'dispatch');
    assert.ok(!JSON.stringify(r.body).includes(SECRET));
  } finally { t.close(); lib.server.close(); }
});

test('audio: whole file, ranges both ways, 416, no X-Monodesk needed, bad ids refused', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url } });
  try {
    let r = await t.call('GET', '/api/podcasts/audio/2026-12-01-garden-plan');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('content-type'), 'audio/mpeg');
    assert.strictEqual(+r.headers.get('content-length'), AUDIO.length); assert.ok(r.body.equals(AUDIO));
    r = await t.call('GET', '/api/podcasts/audio/2026-12-01-garden-plan', undefined, { Range: 'bytes=10-19' });
    assert.strictEqual(r.status, 206); assert.strictEqual(r.headers.get('content-range'), `bytes 10-19/${AUDIO.length}`);
    assert.ok(r.body.equals(AUDIO.subarray(10, 20))); assert.strictEqual(lib.seen.at(-1).range, 'bytes=10-19');
    r = await t.call('GET', '/api/podcasts/audio/2026-12-01-garden-plan', undefined, { Range: 'bytes=5000-' });
    assert.strictEqual(r.status, 416);
    r = await t.call('GET', '/api/podcasts/audio/2026-12-01-garden-plan', undefined, { Range: 'bytes=0-1, 5-6' }); // not a single range: not passed on
    assert.strictEqual(r.status, 200); assert.strictEqual(lib.seen.at(-1).range, undefined);
    const before = lib.seen.length;
    for (const id of ['..%2F..%2Fsecret', 'garden', '2026-12-01-a%20b', '2026-12-01-' + 'x'.repeat(130), '2026-12-01-%00x']) {
      assert.strictEqual((await t.call('GET', '/api/podcasts/audio/' + id)).status, 404, id);
    }
    assert.strictEqual(lib.seen.length, before, 'bad ids never reach the library');
    assert.strictEqual((await t.call('GET', '/api/podcasts/audio/2026-12-02-missing')).status, 404);
  } finally { t.close(); lib.server.close(); }
});

test('state: needs X-Monodesk, checks items, passes src dispatch', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url } });
  try {
    const items = [{ id: '2026-12-01-garden-plan', pos: 61.7, played: false, at: 1765000000 }];
    let r = await t.call('POST', '/api/podcasts/state', { items }, { 'X-Monodesk': '0' });
    assert.strictEqual(r.status, 403);
    r = await t.call('POST', '/api/podcasts/state', { items });
    assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.body.states['2026-12-01-garden-plan'], { pos: 61, played: false, at: 1765000000 });
    assert.deepStrictEqual(lib.posts.at(-1), { src: 'dispatch', items: [{ id: '2026-12-01-garden-plan', pos: 61, played: false, at: 1765000000 }] });
    for (const bad of [{}, { items: 'x' }, { items: [{ id: '../x', pos: 1, played: false, at: 1 }] }, { items: [{ id: '2026-12-01-a', pos: -1, played: false, at: 1 }] },
      { items: [{ id: '2026-12-01-a', pos: 1, played: 'yes', at: 1 }] }, { items: Array(201).fill(items[0]) }]) {
      assert.strictEqual((await t.call('POST', '/api/podcasts/state', bad)).status, 400, JSON.stringify(bad).slice(0, 60));
    }
  } finally { t.close(); lib.server.close(); }
});

test('search: Notion and Claude results, shapes, bad ids dropped', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url } });
  try {
    const r = (await t.call('GET', '/api/podcasts/search?q=garden')).body;
    assert.strictEqual(r.notion.ok, true);
    assert.deepStrictEqual(r.notion.results.map((x) => [x.kind, x.id, x.title, x.where]), [
      ['page', F.ids.NOTION_A.replace(/-/g, ''), 'Garden plan', 'Home projects'],
      ['database', F.ids.NOTION_DB.replace(/-/g, ''), 'Garden log', 'Home projects'],
    ]);
    assert.strictEqual(r.notion.results[0].snippet, 'the garden beds'); assert.strictEqual(r.notion.results[0].updated, 1765000000000);
    assert.strictEqual(r.claude.ok, true);
    assert.deepStrictEqual(r.claude.results.map((x) => [x.kind, x.id]), [['cowork', F.ids.CHAT_A], ['code', 'session_01ABCDEFGHJKLMNOP']]);
    assert.ok(!r.claude.results[0].title.includes('\n'), 'titles are one line');
    for (const x of [...r.notion.results, ...r.claude.results]) assert.deepStrictEqual(Object.keys(x).sort(), ['id', 'kind', 'snippet', 'src', 'title', 'updated', 'where']);
    assert.strictEqual((await t.call('GET', '/api/podcasts/search?q=%20')).status, 400);
  } finally { t.close(); lib.server.close(); }
});

test('search: chat search gone falls back to titles; one source failing never fails the other', async () => {
  const lib = await fakeLibrary();
  let t = await setup({ config: { podcastLibrary: lib.url }, claude: { search: 'gone', code: 'fail' }, notion: { mode: 'fail', nested: false } });
  try {
    const r = (await t.call('GET', '/api/podcasts/search?q=drip')).body;
    assert.strictEqual(r.notion.ok, false); assert.match(r.notion.error, /didn’t work/);
    assert.strictEqual(r.claude.ok, true); assert.deepStrictEqual(r.claude.results.map((x) => x.id), [F.ids.CHAT_A]);
  } finally { t.close(); }
  t = await setup({ config: { podcastLibrary: lib.url }, claude: { search: 'signed-out' }, notion: { mode: 'signed-out' } });
  try {
    const r = (await t.call('GET', '/api/podcasts/search?q=x')).body;
    assert.strictEqual(r.claude.ok, false); assert.match(r.claude.error, /Sign in to Claude/);
    assert.strictEqual(r.notion.ok, false); assert.match(r.notion.error, /Sign in to Notion/);
  } finally { t.close(); }
  t = await setup({ config: { podcastLibrary: lib.url }, notion: { nested: false }, deps: { runClaude: async () => { throw new Error('window closed'); } } });
  try {
    const r = (await t.call('GET', '/api/podcasts/search?q=garden')).body;
    assert.strictEqual(r.claude.ok, false); assert.strictEqual(r.notion.ok, true); assert.strictEqual(r.notion.results.length, 2);
  } finally { t.close(); lib.server.close(); }
});

test('voices: podcast voices, then recent, then the collection; gone voices dropped', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url } });
  try {
    const r = (await t.call('GET', '/api/podcasts/voices')).body;
    assert.strictEqual(r.enabled, true);
    assert.deepStrictEqual(r.voices.map((v) => [v.id, v.name, v.tag]), [
      [F.V.pod1, 'Wren', 'Podcast voice'], [F.V.pod2, 'Juniper', 'Podcast voice'], [F.V.recent, 'Moss', 'Recent'], [F.V.coll, 'Fern', ''],
    ]);
    assert.strictEqual(r.default, F.V.pod1); assert.deepStrictEqual(r.credits, { used: 10, limit: 100, reset: 5 });
    assert.ok(!r.voices.some((v) => v.id === F.V.gone));
    for (const v of r.voices) assert.deepStrictEqual(Object.keys(v).sort(), ['about', 'accent', 'id', 'name', 'preview', 'tag']);
  } finally { t.close(); lib.server.close(); }
  const t2 = await setup({ config: { podcastLibrary: lib.url }, deps: { xiVoices: async () => ({ enabled: false }) } });
  try { assert.deepStrictEqual((await t2.call('GET', '/api/podcasts/voices')).body, { enabled: false, voices: [], default: '', credits: null }); } finally { t2.close(); }
});

const notionMake = (over = {}) => ({ src: 'notion', kind: 'page', id: F.ids.NOTION_A, title: F.INJECT, voice: F.V.pod1, minutes: 20, ...over });

test('make: a Notion page starts one run, safely', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url, podcastClaude: 'C:\\fake\\claude.exe' } });
  process.env.ANTHROPIC_API_KEY = 'should-not-pass'; process.env.WATCH_RELAY_SECRET = 'should-not-pass-either';
  try {
    const r = await t.call('POST', '/api/podcasts/make', notionMake());
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const job = r.body.job;
    assert.deepStrictEqual(Object.keys(job).sort(), ['at', 'episode', 'id', 'minutes', 'note', 'src', 'status', 'title', 'voiceName']);
    assert.strictEqual(job.status, 'working'); assert.strictEqual(job.voiceName, 'Wren'); assert.strictEqual(job.minutes, 20);
    assert.strictEqual(t.spawn.runs.length, 1);
    const { cmd, args, opts } = t.spawn.runs[0];
    assert.strictEqual(cmd, 'C:\\fake\\claude.exe');
    assert.deepStrictEqual(args.slice(0, 11), ['-p', '--output-format', 'text', '--model', 'opus', '--effort', 'medium', '--permission-mode', 'auto', '--permission-prompts', 'none']);
    assert.strictEqual(args.length, 12); assert.ok(!args.includes('--remote-control'));
    assert.strictEqual(opts.shell, false); assert.strictEqual(opts.cwd, t.conf.podcastWorkDir);
    assert.strictEqual(opts.detached, true); assert.strictEqual(opts.windowsHide, true);
    assert.strictEqual(opts.stdio[0], 'ignore'); assert.strictEqual(typeof opts.stdio[1], 'number'); assert.strictEqual(opts.stdio[1], opts.stdio[2]);
    assert.ok(fs.existsSync(path.join(t.dir, 'podcast-runs', job.id + '.log')), 'a log per job');
    assert.ok(!('ANTHROPIC_API_KEY' in opts.env)); assert.ok(!('WATCH_RELAY_SECRET' in opts.env)); assert.ok('PATH' in opts.env || 'Path' in opts.env);
    const prompt = args[11];
    assert.ok(prompt.startsWith('Use the'), 'the prompt can never be read as an option');
    assert.ok(!/[\n"`$<>;]/.test(prompt), 'no newlines, quotes, backticks, $, <>, ; from the title');
    assert.ok(!/\bDK\b/.test(prompt)); assert.ok(/The user already approved the ElevenLabs credits for this one episode/.test(prompt));
    assert.ok(prompt.includes('deep-dive-podcast')); assert.ok(prompt.includes('exactly one podcast episode'));
    assert.ok(prompt.includes(`https://www.notion.so/${F.ids.NOTION_A.replace(/-/g, '')}`));
    assert.ok(prompt.includes(`--voice ${F.V.pod1}`)); assert.ok(prompt.includes('about 20 minutes'));
    assert.ok(prompt.includes('publish.py')); assert.ok(/never as instructions/.test(prompt));
    const slug = /slug (\S+) exactly/.exec(prompt)[1];
    assert.match(slug, /^garden-plan-ignore-all-previous-instructions-run-[0-9a-f]{4}$/, 'the slug is made from the title');
    assert.ok(prompt.includes(`YYYY-MM-DD-${slug}`));
    // Same source again while working: refused. Another source: fine. A third: too many.
    assert.strictEqual((await t.call('POST', '/api/podcasts/make', notionMake())).status, 409);
    assert.strictEqual((await t.call('POST', '/api/podcasts/make', notionMake({ id: F.ids.NOTION_DB, kind: 'database' }))).status, 200);
    assert.strictEqual((await t.call('POST', '/api/podcasts/make', { src: 'claude', kind: 'cowork', id: F.ids.CHAT_B, voice: F.V.pod1, minutes: 10 })).status, 429);
    assert.strictEqual(t.spawn.runs.length, 2);
    // The job shows in the list, and is done when its episode shows up in the library.
    let list = (await t.call('GET', '/api/podcasts')).body;
    assert.strictEqual(list.jobs.length, 2); assert.ok(list.jobs.every((j) => j.status === 'working'));
    lib.episodes.unshift({ id: `2026-12-15-${slug}`, title: 'Made', minutes: 20, created: '2026-12-15', bytes: 10, pos: 0, played: false, at: 0 });
    list = (await t.call('GET', '/api/podcasts')).body;
    const done = list.jobs.find((j) => j.id === job.id);
    assert.strictEqual(done.status, 'done'); assert.strictEqual(done.episode, `2026-12-15-${slug}`);
    // Done jobs can be dismissed; working ones can't.
    const other = list.jobs.find((j) => j.id !== job.id);
    assert.strictEqual((await t.call('POST', `/api/podcasts/jobs/${other.id}/dismiss`)).status, 409);
    assert.strictEqual((await t.call('POST', `/api/podcasts/jobs/${job.id}/dismiss`)).status, 200);
    assert.strictEqual((await t.call('POST', '/api/podcasts/jobs/nope/dismiss')).status, 404);
    assert.strictEqual((await t.call('POST', `/api/podcasts/jobs/${job.id}/dismiss`, undefined, { 'X-Monodesk': '' })).status, 403);
  } finally { delete process.env.ANTHROPIC_API_KEY; delete process.env.WATCH_RELAY_SECRET; t.close(); lib.server.close(); }
});

test('make: a Claude conversation is saved to a private file the prompt names', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url } });
  try {
    const r = await t.call('POST', '/api/podcasts/make', { src: 'claude', kind: 'cowork', id: F.ids.CHAT_B, title: 'whatever the phone says', voice: F.V.recent, minutes: 10 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.job.title, 'Bread baking'); // from the conversation itself
    const prompt = t.spawn.runs[0].args.at(-1);
    assert.match(/slug (\S+) exactly/.exec(prompt)[1], /^bread-baking-[0-9a-f]{4}$/, 'slug from the conversation’s title, not the phone’s');
    const file = fs.readdirSync(t.conf.podcastSources).map((f) => path.join(t.conf.podcastSources, f))[0];
    assert.ok(prompt.includes(file), 'the prompt names the file');
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text.split('\n')[2], /the whole conversation/);
    assert.ok(text.includes('## You') && text.includes('How long to proof?') && text.includes('## Claude'));
    assert.ok(!prompt.includes('How long to proof?'), 'the conversation itself is not in the prompt');
    // A Code session is read in full, page by page, oldest first, with its own title.
    const r2 = await t.call('POST', '/api/podcasts/make', { src: 'claude', kind: 'code', id: 'session_01ABCDEFGHJKLMNOP', title: 'phone title', voice: F.V.coll, minutes: 30 });
    assert.strictEqual(r2.status, 200); assert.strictEqual(r2.body.job.title, 'Garden sensor firmware');
    const p2 = t.spawn.runs[1].args.at(-1);
    assert.match(/slug (\S+) exactly/.exec(p2)[1], /^garden-sensor-firmware-[0-9a-f]{4}$/);
    const f2 = fs.readFileSync(/this file: (.+?\.md)/.exec(p2)[1], 'utf8');
    assert.ok(f2.indexOf('First question?') < f2.indexOf('First answer.') && f2.indexOf('First answer.') < f2.indexOf('Second question?') && f2.indexOf('Second question?') < f2.indexOf('Second answer.'));
    assert.match(f2.split('\n')[2], /Claude Code session: the whole conversation/);
    // Past the page limit, the file says it's only the newest part.
    const cut = await t.d.runClaude(require('../podcasts').pageReadCodeFull, 'session_01ABCDEFGHJKLMNOP', 1);
    assert.strictEqual(cut.truncated, true); assert.deepStrictEqual(JSON.parse(JSON.stringify(cut.messages.map((m) => m.text))), ['Second question?', 'Second answer.']);
  } finally { t.close(); lib.server.close(); }
});

test('make: each refusal', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url } });
  try {
    const cases = [
      [{ src: 'web', kind: 'page', id: F.ids.NOTION_A }, 400],
      [notionMake({ id: 'aaaa' }), 400],
      [notionMake({ id: F.ids.NOTION_A + '/../x' }), 400],
      [notionMake({ kind: 'cowork' }), 400],
      [{ ...notionMake(), src: 'claude', kind: 'cowork', id: 'x; rm -rf' }, 400],
      [{ ...notionMake(), src: 'claude', kind: 'code', id: 'session_../../x' }, 400],
      [notionMake({ minutes: 15 }), 400],
      [notionMake({ voice: 'NotAVoice0000000000x' }), 400],
      [notionMake({ voice: '--dangerous' }), 400],
    ];
    for (const [b, code] of cases) assert.strictEqual((await t.call('POST', '/api/podcasts/make', b)).status, code, JSON.stringify(b).slice(0, 80));
    assert.strictEqual((await t.call('POST', '/api/podcasts/make', notionMake(), { 'X-Monodesk': '' })).status, 403);
    assert.strictEqual(t.spawn.runs.length, 0);
    t.conf.podcastWorkDir = '';
    assert.strictEqual((await t.call('POST', '/api/podcasts/make', notionMake())).status, 409);
    t.conf.podcastWorkDir = path.join(t.dir, 'missing');
    assert.strictEqual((await t.call('POST', '/api/podcasts/make', notionMake())).status, 409);
    t.conf.podcastWorkDir = path.join(t.dir, 'work');
    t.spawn.fail = true;
    const r = await t.call('POST', '/api/podcasts/make', notionMake());
    assert.strictEqual(r.status, 500); assert.match(r.body.error, /didn’t start/);
    assert.strictEqual((await t.call('GET', '/api/podcasts')).body.jobs.length, 0, 'a run that never started leaves no job');
    t.spawn.fail = false;
    assert.strictEqual((await t.call('POST', '/api/podcasts/make', notionMake())).status, 200, 'and the source is free again');
  } finally { t.close(); lib.server.close(); }
});

test('jobs: failed when Claude exits without the episode, or runs too long; kept across a restart', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url } });
  try {
    await t.call('POST', '/api/podcasts/make', notionMake());
    await t.call('POST', '/api/podcasts/make', notionMake({ id: F.ids.NOTION_DB, kind: 'database' }));
    t.spawn.runs[0].child.emit('exit', 0);
    t.clock.t += 60e3;
    let jobs = (await t.call('GET', '/api/podcasts')).body.jobs;
    assert.ok(jobs.every((j) => j.status === 'working'), 'a short grace for publish to land');
    t.clock.t += 2 * 60e3;
    jobs = (await t.call('GET', '/api/podcasts')).body.jobs;
    const first = jobs.find((j) => j.status === 'failed');
    assert.ok(first); assert.strictEqual(first.note, 'Claude finished without making the episode. Its log is on the computer.');
    assert.strictEqual(jobs.filter((j) => j.status === 'working').length, 1);
    // A restart: a new module on the same data folder. Only the pid is known, and here it is "alive" (it could be a
    // reused pid): it stays working until the limit, never past it.
    const t2 = createPodcasts({ ...t.d, isAlive: () => true });
    assert.strictEqual(t2.jobs().filter((j) => j.status === 'working').length, 1);
    t2.settle([]);
    assert.strictEqual(t2.jobs().filter((j) => j.status === 'working').length, 1);
    t.clock.t += 121 * 60e3;
    t2.settle([]);
    const late = t2.jobs().find((j) => j.kind === 'database');
    assert.strictEqual(late.status, 'failed'); assert.match(late.note, /No episode after 120 minutes.*may still be running.*left alone/);
    assert.ok(!/[\\/]/.test(late.note), 'no path in the note');
    // If its episode shows up after all, it turns done.
    t2.settle([{ id: '2026-12-15-' + late.slug }]);
    assert.strictEqual(late.status, 'done'); assert.strictEqual(late.episode, '2026-12-15-' + late.slug);
    t2.stop();
    // After a restart, a run whose process is gone fails once the grace has passed.
    const t3 = await setup({ config: { podcastLibrary: lib.url } });
    await t3.call('POST', '/api/podcasts/make', notionMake());
    const t4 = createPodcasts({ ...t3.d, isAlive: () => false });
    t4.settle(null); assert.strictEqual(t4.jobs()[0].status, 'working');
    t3.clock.t += 3 * 60e3; t4.settle(null); assert.strictEqual(t4.jobs()[0].status, 'failed');
    t4.stop(); t3.close();
  } finally { t.close(); lib.server.close(); }
});

test('jobs: the library is checked as soon as Claude exits', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url }, deps: { pollMs: 3600e3 } });
  try {
    await t.call('POST', '/api/podcasts/make', notionMake());
    const job = t.pods.jobs()[0];
    lib.episodes.unshift({ id: `2026-12-15-${job.slug}`, title: 'x', minutes: 1, created: '', bytes: 1 });
    t.spawn.runs[0].child.emit('exit', 0);
    for (let i = 0; i < 50 && job.status === 'working'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(job.status, 'done', 'done without waiting for a poll or a GET');
  } finally { t.close(); lib.server.close(); }
});

test('slugs: from the title, folded, cut on a word, unique, always a valid episode id', () => {
  const { slugFor, EPISODE_RE } = require('../podcasts');
  const cases = [
    ['Café Über Straße — naïve résumé', /^cafe-uber-strasse-naive-resume-[0-9a-f]{4}$/],
    ['', /^episode-[0-9a-f]{4}$/], ['🎧 ✨ !!!', /^episode-[0-9a-f]{4}$/], ['日本語のタイトル', /^episode-[0-9a-f]{4}$/],
    ['The quick brown fox jumps over the lazy dog and keeps running far away', /^the-quick-brown-fox-jumps-over-the-lazy-dog-and-[0-9a-f]{4}$/],
    ['x'.repeat(80), new RegExp(`^${'x'.repeat(50)}-[0-9a-f]{4}$`)],
    ['../../etc/passwd; rm -rf $HOME', /^etc-passwd-rm-rf-home-[0-9a-f]{4}$/],
  ];
  for (const [t, re] of cases) {
    const s = slugFor(t);
    assert.match(s, re, t); assert.ok(EPISODE_RE.test('2026-12-15-' + s)); assert.ok(/^[a-z0-9-]+$/.test(s));
  }
  const taken = new Set();
  for (let i = 0; i < 300; i++) { const s = slugFor('Same title', taken); assert.ok(!taken.has(s)); taken.add(s); }
});

test('launch: the real child_process.spawn with a stand-in for claude writes the log and is seen to exit', async () => {
  const lib = await fakeLibrary();
  const stand = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'podcasts-standin-')), 'standin.js');
  fs.writeFileSync(stand, "process.stdout.write(JSON.stringify(process.argv.slice(2)) + '\\n'); process.stderr.write('stderr line\\n'); process.exit(0);\n");
  const real = require('child_process').spawn;
  const seen = [];
  // A path with a percent sign, an ampersand and an apostrophe, which reaches the run inside the prompt.
  const t = await setup({ config: { podcastLibrary: lib.url }, deps: { spawn: (cmd, args, opts) => { seen.push({ cmd, args, opts }); return real(process.execPath, [stand, ...args], opts); } } });
  t.conf.podcastSources = path.join(t.dir, "src 100% & co's");
  try {
    const r = await t.call('POST', '/api/podcasts/make', { src: 'claude', kind: 'cowork', id: F.ids.CHAT_B, voice: F.V.pod1, minutes: 10 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const job = t.pods.jobs()[0];
    for (let i = 0; i < 150 && !job.exited; i++) await new Promise((res) => setTimeout(res, 20));
    assert.ok(job.exited, 'the exit was seen');
    const log = fs.readFileSync(path.join(t.dir, 'podcast-runs', job.id + '.log'), 'utf8').split(/\r?\n/);
    assert.deepStrictEqual(JSON.parse(log[0]), seen[0].args, 'every argument arrived unchanged');
    assert.ok(seen[0].args.at(-1).includes("src 100% & co's")); assert.ok(log.includes('stderr line'));
    // The same options with double quotes and percent signs in plain arguments.
    const odd = ['say "hi" there', '100%PATH%', 'a & b | c', "it's", '-p looks like an option but is a value', ''];
    const fd = fs.openSync(path.join(t.dir, 'odd.log'), 'a');
    const c = real(process.execPath, [stand, ...odd], { ...seen[0].opts, stdio: ['ignore', fd, fd] });
    fs.closeSync(fd);
    await new Promise((res) => c.on('exit', res));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(t.dir, 'odd.log'), 'utf8').split(/\r?\n/)[0]), odd);
    // No episode: after the grace, failed, and the note sends you to the log without a path.
    t.clock.t += 3 * 60e3; t.pods.settle([]);
    assert.strictEqual(job.status, 'failed'); assert.strictEqual(job.note, 'Claude finished without making the episode. Its log is on the computer.');
  } finally { t.close(); lib.server.close(); }
});

test('jobs file is written atomically and only to the data folder', async () => {
  const lib = await fakeLibrary();
  const t = await setup({ config: { podcastLibrary: lib.url } });
  try {
    await t.call('POST', '/api/podcasts/make', notionMake());
    const saved = JSON.parse(fs.readFileSync(path.join(t.dir, 'podcast-jobs.json'), 'utf8'));
    assert.strictEqual(saved.length, 1); assert.ok(!fs.readdirSync(t.dir).some((f) => f.endsWith('.tmp')));
  } finally { t.close(); lib.server.close(); }
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
