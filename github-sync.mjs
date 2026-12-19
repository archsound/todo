/**
 * Direct GitHub Contents API client for browser-based todo.md sync.
 * Credentials are stored strictly in the local browser's localStorage.
 */

const STORAGE_KEY = 'personal_gh_sync_v1';

export function loadGitHubConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const cfg = JSON.parse(raw);
    if (cfg && cfg.owner && cfg.repo && cfg.token) {
      return {
        owner: String(cfg.owner).trim(),
        repo: String(cfg.repo).trim(),
        branch: String(cfg.branch || 'main').trim(),
        path: String(cfg.path || 'todo.md').trim(),
        token: String(cfg.token).trim(),
      };
    }
  } catch {
    // ignore corrupted localStorage
  }
  return null;
}

export function saveGitHubConfig(cfg) {
  const clean = {
    owner: String(cfg.owner || '').trim(),
    repo: String(cfg.repo || '').trim(),
    branch: String(cfg.branch || 'main').trim() || 'main',
    path: String(cfg.path || 'todo.md').trim() || 'todo.md',
    token: String(cfg.token || '').trim(),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
  return clean;
}

export function clearGitHubConfig() {
  localStorage.removeItem(STORAGE_KEY);
}

/**
 * Optional URL hash prefill: #owner=archsound&repo=personal&branch=main&path=todo.md
 * Never reads or accepts tokens from the URL.
 */
export function parseHashPrefill() {
  const hash = (window.location.hash || '').replace(/^#/, '');
  if (!hash) return {};
  const params = new URLSearchParams(hash);
  const out = {};
  for (const key of ['owner', 'repo', 'branch', 'path']) {
    const val = params.get(key);
    if (val) out[key] = val.trim();
  }
  return out;
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function contentUrl(cfg, includeRef = false) {
  const encodedPath = cfg.path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const base = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encodedPath}`;
  return includeRef ? `${base}?ref=${encodeURIComponent(cfg.branch)}&_=${Date.now()}` : base;
}

function authHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

export async function fetchTodoFromGitHub(cfg) {
  const res = await fetch(contentUrl(cfg, true), {
    headers: authHeaders(cfg.token),
    cache: 'no-store',
  });
  if (res.status === 401) {
    throw new Error('GitHub token unauthorized (check token & expiration)');
  }
  if (res.status === 404) {
    throw new Error(`Not found: ${cfg.owner}/${cfg.repo}/${cfg.path} on ${cfg.branch}`);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`GitHub read failed (${res.status}): ${detail.slice(0, 140)}`);
  }
  const data = await res.json();
  return {
    markdown: decodeBase64Utf8(data.content),
    sha: data.sha,
    htmlUrl: data.html_url,
  };
}

export async function saveTodoToGitHub(cfg, markdown, sha, message = 'Update todo.md') {
  const normalized = markdown.endsWith('\n') ? markdown : `${markdown}\n`;
  const body = {
    message,
    content: encodeBase64Utf8(normalized),
    branch: cfg.branch,
  };
  if (sha) body.sha = sha;

  const res = await fetch(contentUrl(cfg, false), {
    method: 'PUT',
    headers: {
      ...authHeaders(cfg.token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (res.status === 409) {
    const err = new Error('CONFLICT');
    err.code = 'CONFLICT';
    throw err;
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error('GitHub write denied (token needs Contents: Read & Write on this repo)');
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`GitHub save failed (${res.status}): ${detail.slice(0, 140)}`);
  }

  const data = await res.json();
  return {
    markdown: normalized,
    sha: data.content?.sha || sha,
  };
}
