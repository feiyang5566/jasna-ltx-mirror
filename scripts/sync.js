import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const destination = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const api = 'https://api.github.com/repos/qun950303/jasna-ltx';
const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'jasna-ltx-sync' };
const timeout = () => AbortSignal.timeout(60000);

const files = [
  {
    path: 'data/movies.json',
    validate(text) {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items) || parsed.items.length === 0) {
        throw new Error('Upstream data has no nonempty items list; refusing to replace local data');
      }
      return parsed;
    },
  },
  {
    path: 'index.html',
    validate(text) {
      if (!/^\s*<!doctype html/i.test(text) || !text.includes('ltx-app') || !text.includes('data/movies.json')) {
        throw new Error('Upstream index.html failed sanity check');
      }
      return null;
    },
  },
  {
    path: 'js/app.js',
    validate(text) {
      if (text.length < 1000 || !text.includes('data/movies.json') || !text.includes('escapeHtml')) {
        throw new Error('Upstream js/app.js failed sanity check');
      }
      return null;
    },
  },
  {
    path: 'css/style.css',
    validate(text) {
      if (text.length < 1000 || !text.includes('--bg-base')) {
        throw new Error('Upstream css/style.css failed sanity check');
      }
      return null;
    },
  },
  {
    path: 'robots.txt',
    validate(text) {
      if (!text.startsWith('User-agent:')) {
        throw new Error('Upstream robots.txt failed sanity check');
      }
      return null;
    },
  },
];

async function fetchUpstream(path) {
  const metadataResponse = await fetch(`${api}/contents/${path}`, { headers, signal: timeout() });
  if (!metadataResponse.ok) throw new Error(`Upstream lookup failed for ${path}: HTTP ${metadataResponse.status}`);
  const metadata = await metadataResponse.json();
  if (!/^[0-9a-f]{40}$/.test(metadata.sha ?? '')) throw new Error(`Invalid upstream SHA for ${path}`);

  const blobResponse = await fetch(`${api}/git/blobs/${metadata.sha}`, { headers, signal: timeout() });
  if (!blobResponse.ok) throw new Error(`Upstream download failed for ${path}: HTTP ${blobResponse.status}`);
  const blob = await blobResponse.json();
  if (blob.encoding !== 'base64' || typeof blob.content !== 'string') {
    throw new Error(`Unexpected upstream blob encoding for ${path}`);
  }
  return Buffer.from(blob.content, 'base64').toString('utf8');
}

const changed = [];

for (const file of files) {
  const incoming = await fetchUpstream(file.path);
  const parsed = file.validate(incoming);

  let existing = null;
  try {
    existing = await readFile(destination(file.path), 'utf8');
  } catch {
    existing = null;
  }

  const normalize = (value) => (value === null ? null : value.replace(/\r\n/g, '\n'));
  if (normalize(existing) === normalize(incoming)) {
    console.log(`No changes: ${file.path}`);
    continue;
  }

  if (file.path === 'data/movies.json') {
    try {
      const current = JSON.parse(existing);
      if (Array.isArray(current.items) && parsed.items.length < current.items.length) {
        throw new Error(`Upstream item count decreased from ${current.items.length} to ${parsed.items.length}; review manually`);
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        // local file missing or corrupt; replace with validated upstream copy
      } else {
        throw error;
      }
    }
  }

  const target = destination(file.path);
  const temporary = `${target}.tmp`;
  try {
    await writeFile(temporary, incoming, 'utf8');
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  changed.push(file.path);
  console.log(`Updated: ${file.path}`);
}

if (changed.length === 0) {
  console.log('Everything is up to date.');
} else {
  console.log(`Changed files: ${changed.join(', ')}`);
}
