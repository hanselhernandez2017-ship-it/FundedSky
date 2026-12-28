// SkyX v2 preview (web/trade2): builds the app without changing anything live. Not part of `npm run build`.
//
//   node scripts/build-trade2.js           build both outputs
//   node scripts/build-trade2.js --live    build the live platform from src/main-live.js: web/dist/trade2.html with
//                                          web/dist/static/trade2.js and trade2.css (part of `npm run build`, through build-web.js).
//                                          It FAILS if the mock engine or the demo states end up in the bundle.
//   node scripts/build-trade2.js --check   only bundle and syntax-check (exit 1 on an error)
//
// Outputs (web/dist is git-ignored; nothing here is deployed):
//   web/dist/trade2-single.html             ONE self-contained HTML file: every module, every CSS file and the vendored
//                                           Lightweight Charts inlined. This is the file to publish as a private preview link.
//   web/dist/static/trade2/index.html       the same app loading its ES modules from web/dist/static/trade2/src (for
//   web/dist/static/trade2/src/**           debugging), served locally at http://fundedsky.localhost:<port>/static/trade2/
//   web/dist/static/trade2/single.html      copy of the single file, served locally next to it
//
// The bundler is tiny and only understands the module style used in web/trade2/src (see web/trade2/README.md):
//   import { a, b as c } from './x.js';   import * as ns from './x.js';
//   export function f / export async function f / export const|let|class x / export { a, b as c };
// No default exports, no dynamic import(), no circular imports. Each module becomes a function scope, in dependency order.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'web', 'trade2');
const SRC = path.join(APP, 'src');
const DIST = path.join(ROOT, 'web', 'dist');
const OUT = path.join(DIST, 'static', 'trade2');
const VEN = path.join(ROOT, 'web', 'vendor', 'lightweight-charts');
const CHECK = process.argv.includes('--check');
const LIVE = process.argv.includes('--live');
const MOCK = (id) => id.startsWith('engine/mock/') || id === 'shell/demo.js';

const rel = (abs) => path.relative(SRC, abs).split(path.sep).join('/');
const fail = (msg) => { console.error('build-trade2: ' + msg); process.exit(1); };

const RE = {
  named: /^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]\s*;?[ \t]*$/gm,
  ns: /^import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]\s*;?[ \t]*$/gm,
  bare: /^import\s*['"]([^'"]+)['"]\s*;?[ \t]*$/gm,
  decl: /^export\s+(async\s+function\*?|function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
  list: /^export\s*\{([^}]*)\}\s*;?[ \t]*$/gm
};

const modules = new Map();
const order = [];

function load(abs, stack = []) {
  const id = rel(abs);
  if (stack.includes(id)) fail('circular import: ' + stack.concat(id).join(' -> '));
  if (modules.has(id)) return id;
  if (LIVE && MOCK(id)) fail('the live build must not contain ' + id + ' (imported by ' + stack[stack.length - 1] + ')');
  if (!fs.existsSync(abs)) fail('missing module ' + id + (stack.length ? ' (imported by ' + stack[stack.length - 1] + ')' : ''));
  let code = fs.readFileSync(abs, 'utf8');
  const deps = [];
  const exportsList = [];
  const resolve = (spec) => {
    if (!spec.startsWith('.')) fail(id + ': only relative imports are supported (' + spec + ')');
    const depAbs = path.resolve(path.dirname(abs), spec);
    deps.push(depAbs);
    return rel(depAbs);
  };
  code = code.replace(RE.named, (m, names, spec) => {
    const parts = names.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
      const [a, b] = x.split(/\s+as\s+/);
      return b ? a + ': ' + b : a;
    });
    return 'const { ' + parts.join(', ') + ' } = __m[' + JSON.stringify(resolve(spec)) + '];';
  });
  code = code.replace(RE.ns, (m, name, spec) => 'const ' + name + ' = __m[' + JSON.stringify(resolve(spec)) + '];');
  code = code.replace(RE.bare, (m, spec) => { resolve(spec); return ''; });
  code = code.replace(RE.decl, (m, kind, name) => { exportsList.push([name, name]); return kind + ' ' + name; });
  code = code.replace(RE.list, (m, names) => {
    names.split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => {
      const [a, b] = x.split(/\s+as\s+/);
      exportsList.push([b || a, a]);
    });
    return '';
  });
  const left = code.match(/^\s*(import|export)\b.*$/m);
  if (left) fail(id + ': unsupported module syntax: ' + left[0].trim());
  if (/\bimport\s*\(/.test(code)) fail(id + ': dynamic import() is not supported');
  modules.set(id, { id, code, exportsList });
  for (const d of deps) load(d, stack.concat(id));
  order.push(id);
  return id;
}

load(path.join(SRC, LIVE ? 'main-live.js' : 'main.js'));

const wrap = (m) => '/* ---- ' + m.id + ' ---- */\n__m[' + JSON.stringify(m.id) + '] = (function () {\n' + m.code + '\nreturn { ' + m.exportsList.map(([ex, local]) => JSON.stringify(ex) + ': ' + local).join(', ') + ' };\n})();\n';
for (const id of order) {
  try { new Function('__m', wrap(modules.get(id))); } catch (e) { fail(id + ': ' + e.message); }
}
const BANNER = LIVE ? '/* SkyX */' : '/* SkyX v2 preview: all modules of web/trade2/src in one script (scripts/build-trade2.js). Sample data only. */';
const bundle = BANNER + '\n(function () {\n\'use strict\';\nconst __m = Object.create(null);\n' + order.map((id) => wrap(modules.get(id))).join('\n') + '})();\n';
try { new Function(bundle); } catch (e) { fail('bundle: ' + e.message); }
/* a second guard, on the text itself: a mock copied or renamed into another folder is still a mock */
if (LIVE && /\b(createMockEngine|createLedger|bootScenario)\b/.test(bundle)) fail('the live bundle contains mock or demo code');

// CSS: core first, then the shell, then every area folder alphabetically (a new area's CSS is picked up by itself)
const cssFiles = [];
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).forEach((d) => {
  const p = path.join(dir, d.name);
  if (d.isDirectory()) walk(p); else if (d.name.endsWith('.css')) cssFiles.push(rel(p));
});
walk(SRC);
const rank = (f) => (f.startsWith('core/') ? 0 : f.startsWith('shell/') ? 1 : 2);
cssFiles.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

console.log('build-trade2: ' + order.length + ' modules, ' + cssFiles.length + ' CSS files, syntax ok');
if (CHECK) process.exit(0);

const tpl = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
const lwc = fs.readFileSync(path.join(VEN, 'lightweight-charts.standalone.production.js'), 'utf8');
const css = cssFiles.map((f) => '/* ' + f + ' */\n' + fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n');
const size = fs.readFileSync(path.join(ROOT, 'web', 'runtime', 'sizeart.js'), 'utf8');
const safe = (js) => js.replace(/<\/(script)/gi, '<\\/$1');
const fill = (s, map) => s.replace(/<!--T2:(\w+)-->/g, (m, k) => map[k]);

/* the coin logo files core/coins.js asks for (/static/coins/x.svg), with their CC0 licence text */
fs.cpSync(path.join(APP, 'coins'), path.join(DIST, 'static', 'coins'), { recursive: true });

if (LIVE) {
  /* script and styles as files (cached for good: the ?v= is their content), the chart library from build-web.js */
  const hash = (s) => require('crypto').createHash('sha1').update(s).digest('hex').slice(0, 10);
  /* SkyX's own Glass X tab and app icons (tools/brand/skyxmark.py); the apple-touch link stops server/seo.js adding the FS one */
  const icons = [192, 48, 32, 16].map((n) => '<link rel="icon" type="image/png" sizes="' + n + 'x' + n + '" href="/static/x-' + (n === 192 ? 'icon-' : 'favicon-') + n + '.png?v=2">').join('') + '<link rel="apple-touch-icon" href="/static/x-apple-touch-icon.png?v=2">';
  const page = fill(tpl.replace('<title>SkyX (Preview)</title>', '<title>SkyX</title>' + icons), {
    CSS: '<link rel="stylesheet" href="/static/trade2.css?v=' + hash(css) + '">',
    SIZE: '<script src="/static/sizeart.js?v=' + hash(size) + '"></script>',
    LWC: '<script src="/static/lwc.js"></script>',
    APP: '<script src="/static/trade2.js?v=' + hash(bundle) + '"></script>'
  });
  fs.mkdirSync(path.join(DIST, 'static'), { recursive: true });
  fs.writeFileSync(path.join(DIST, 'static', 'trade2.js'), bundle);
  fs.writeFileSync(path.join(DIST, 'static', 'trade2.css'), css);
  fs.writeFileSync(path.join(DIST, 'trade2.html'), page);
  console.log('build-trade2: wrote web/dist/trade2.html, static/trade2.js (' + Math.round(bundle.length / 1024) + ' KB) and static/trade2.css');
  process.exit(0);
}

const single = fill(tpl, {
  SIZE: '<script>\n' + safe(size) + '\n</script>',
  CSS: '<style>\n' + css + '\n</style>',
  LWC: '<script>\n/* TradingView Lightweight Charts 5.3.0, Apache License 2.0, https://www.apache.org/licenses/LICENSE-2.0 (NOTICE: web/vendor/lightweight-charts/NOTICE) */\n' + safe(lwc) + '\n</script>',
  APP: '<script>\n' + safe(bundle) + '</script>'
});
const dev = fill(tpl, {
  SIZE: '<script src="/static/sizeart.js"></script>',
  CSS: cssFiles.map((f) => '<link rel="stylesheet" href="src/' + f + '">').join('\n'),
  LWC: '<script src="/static/lwc.js"></script>',
  APP: '<script type="module" src="src/main.js"></script>'
});

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.cpSync(SRC, path.join(OUT, 'src'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'index.html'), dev);
fs.writeFileSync(path.join(OUT, 'single.html'), single);
fs.writeFileSync(path.join(DIST, 'trade2-single.html'), single);
console.log('build-trade2: wrote web/dist/trade2-single.html (' + Math.round(single.length / 1024) + ' KB) and web/dist/static/trade2/');
