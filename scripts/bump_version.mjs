/**
 * Bokilla – Atomic version bumper for GitHub Pages cache-busting & SW/module parity.
 * Usage: node scripts/bump_version.mjs <build> [semver]
 * Example: node scripts/bump_version.mjs 11 3.3
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const buildArg = process.argv[2];
const semverArg = process.argv[3];

if (!buildArg || !/^[1-9]\d*$/.test(buildArg)) {
  console.error('Usage: node scripts/bump_version.mjs <positive-integer-build> [semver]');
  process.exit(1);
}
const build = buildArg;
if (semverArg !== undefined && !/^\d+\.\d+(?:\.\d+)?$/.test(semverArg)) {
  console.error(`Invalid semver "${semverArg}". Expected e.g. 3.3 or 3.3.1`);
  process.exit(1);
}

function writeUpdated(relPath, transform) {
  const fullPath = path.join(rootDir, relPath);
  const before = fs.readFileSync(fullPath, 'utf8');
  const after = transform(before);
  if (after !== before) {
    fs.writeFileSync(fullPath, after, 'utf8');
    console.log(`Updated ${relPath}`);
  } else {
    console.log(`Unchanged ${relPath}`);
  }
}

// 1. index.html — styles.css and js/app.js
writeUpdated('index.html', (src) =>
  src
    .replace(/\.\/css\/styles\.css(?:\?v=\d+)?/g, `./css/styles.css?v=${build}`)
    .replace(/\.\/js\/app\.js(?:\?v=\d+)?/g, `./js/app.js?v=${build}`)
);

// 2. sw.js — CACHE_VERSION and JS/CSS entries in SHELL_FILES (leave HTML/manifest/icons unversioned)
writeUpdated('sw.js', (src) => {
  let out = src.replace(
    /const CACHE_VERSION = 'bokilla-shell-v\d+';/,
    `const CACHE_VERSION = 'bokilla-shell-v${build}';`
  );
  out = out.replace(
    /(const SHELL_FILES = \[)([\s\S]*?)(\];)/,
    (_, head, body, tail) => {
      const nextBody = body
        .replace(/'\.\/css\/styles\.css(?:\?v=\d+)?'/g, `'./css/styles.css?v=${build}'`)
        .replace(/'\.\/js\/([a-zA-Z0-9_-]+\.js)(?:\?v=\d+)?'/g, `'./js/$1?v=${build}'`);
      return head + nextBody + tail;
    }
  );
  return out;
});

// 3. All js/*.js relative imports
const jsDir = path.join(rootDir, 'js');
const jsFiles = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js')).sort();
for (const file of jsFiles) {
  writeUpdated(path.join('js', file), (src) => {
    let out = src.replace(
      /from '(\.\/[a-zA-Z0-9_-]+\.js)(?:\?v=\d+)?'/g,
      `from '$1?v=${build}'`
    );
    out = out.replace(
      /from "(\.\/[a-zA-Z0-9_-]+\.js)(?:\?v=\d+)?"/g,
      `from "$1?v=${build}"`
    );
    if (file === 'app.js') {
      const match = out.match(/const APP_VERSION = 'v([^']+) \(build \d+\)';/);
      if (!match) {
        throw new Error('Could not find APP_VERSION constant in js/app.js');
      }
      const nextSemver = semverArg || match[1];
      out = out.replace(
        /const APP_VERSION = 'v[^']+ \(build \d+\)';/,
        `const APP_VERSION = 'v${nextSemver} (build ${build})';`
      );
    }
    return out;
  });
}

console.log(`Version bump complete: build ${build}${semverArg ? ` (v${semverArg})` : ''}.`);
