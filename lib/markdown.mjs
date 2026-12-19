/**
 * Round-trip safe parser and serializer for todo.md.
 * Shared by both server.mjs and ui/app.js.
 *
 * Syntax:
 *   # Document Title
 *   ## Section Name
 *   - [ ] Task title #tag1 #tag2 !high @2026-12-20
 *     - Indented note or sub-bullet
 *   - [x] Finished task #meta (done: 2026-12-18)
 */

const PRIORITY_ALIASES = new Map([
  ['high', 'high'],
  ['h', 'high'],
  ['1', 'high'],
  ['p1', 'high'],
  ['med', 'med'],
  ['medium', 'med'],
  ['m', 'med'],
  ['2', 'med'],
  ['p2', 'med'],
  ['low', 'low'],
  ['l', 'low'],
  ['3', 'low'],
  ['p3', 'low'],
]);

const TASK_LINE_RE = /^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/;
const SECTION_RE = /^##\s+(.+?)\s*$/;
const TITLE_RE = /^#\s+(.+?)\s*$/;

let nextLocalId = 1;
function makeId(prefix = 't') {
  return `${prefix}_${nextLocalId++}`;
}

export function formatLocalDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function resolveDateKeyword(token, now = new Date()) {
  const lower = token.toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}$/.test(lower)) return lower;
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (lower === 'today') return formatLocalDate(base);
  if (lower === 'tomorrow' || lower === 'tmrw') {
    base.setDate(base.getDate() + 1);
    return formatLocalDate(base);
  }
  if (lower === 'nextweek' || lower === 'next-week') {
    base.setDate(base.getDate() + 7);
    return formatLocalDate(base);
  }
  return null;
}

/**
 * Parse inline metadata (#tags, !priority, @YYYY-MM-DD / @today / @tomorrow, (done: YYYY-MM-DD))
 * out of a task line while leaving natural prose clean.
 */
export function parseTaskText(rawText, now = new Date()) {
  let text = rawText.trim();
  let doneDate = null;
  let priority = null;
  let due = null;
  const tags = [];
  const seenTags = new Set();

  // Extract trailing or inline (done: YYYY-MM-DD)
  text = text.replace(/\s*\(done:\s*(\d{4}-\d{2}-\d{2})\)\s*/gi, (_, dateStr) => {
    doneDate = dateStr;
    return ' ';
  });

  // Token-aware extraction so URLs or emails aren't mangled
  const words = text.split(/\s+/).filter(Boolean);
  const kept = [];

  for (const word of words) {
    // Priority: !high, !med, !low, !1, !2, !3
    const prioMatch = word.match(/^!([a-zA-Z0-9]+)$/);
    if (prioMatch && PRIORITY_ALIASES.has(prioMatch[1].toLowerCase())) {
      priority = PRIORITY_ALIASES.get(prioMatch[1].toLowerCase());
      continue;
    }

    // Due date: @YYYY-MM-DD, @today, @tomorrow, @nextweek
    const dueMatch = word.match(/^@([a-zA-Z0-9-]+)$/);
    if (dueMatch) {
      const resolved = resolveDateKeyword(dueMatch[1], now);
      if (resolved) {
        due = resolved;
        continue;
      }
    }

    // Tag: #word (not pure numbers like #123 issue refs unless wanted? Allow alphanumeric + dash/underscore starting with letter)
    const tagMatch = word.match(/^#([a-zA-Z][a-zA-Z0-9_-]*)$/);
    if (tagMatch) {
      const normalized = tagMatch[1].toLowerCase();
      if (!seenTags.has(normalized)) {
        seenTags.add(normalized);
        tags.push(normalized);
      }
      continue;
    }

    kept.push(word);
  }

  return {
    title: kept.join(' ').trim(),
    tags,
    priority,
    due,
    doneDate,
  };
}

export function formatTaskLine(task) {
  const box = task.done ? 'x' : ' ';
  const parts = [task.title.trim()];
  if (Array.isArray(task.tags)) {
    for (const tag of task.tags) {
      const clean = String(tag).replace(/^#/, '').trim().toLowerCase();
      if (clean) parts.push(`#${clean}`);
    }
  }
  if (task.priority && PRIORITY_ALIASES.has(String(task.priority).toLowerCase())) {
    parts.push(`!${PRIORITY_ALIASES.get(String(task.priority).toLowerCase())}`);
  }
  if (task.due && /^\d{4}-\d{2}-\d{2}$/.test(task.due)) {
    parts.push(`@${task.due}`);
  }
  if (task.done && task.doneDate && /^\d{4}-\d{2}-\d{2}$/.test(task.doneDate)) {
    parts.push(`(done: ${task.doneDate})`);
  }
  const lines = [`- [${box}] ${parts.join(' ').trim()}`];
  if (Array.isArray(task.notes)) {
    for (const note of task.notes) {
      const trimmed = String(note).trim();
      if (trimmed) {
        lines.push(`  - ${trimmed}`);
      }
    }
  }
  return lines.join('\n');
}

export function parseTodoMarkdown(markdown, now = new Date()) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  let title = 'Personal Tasks';
  let foundTitle = false;
  const preamble = [];
  const sections = [];
  let currentSection = null;
  let currentTask = null;

  const ensureSection = (name) => {
    const sec = {
      id: makeId('sec'),
      name,
      tasks: [],
      extraLines: [],
    };
    sections.push(sec);
    currentSection = sec;
    currentTask = null;
    return sec;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (!foundTitle && !currentSection) {
      const titleMatch = line.match(TITLE_RE);
      if (titleMatch) {
        title = titleMatch[1].trim();
        foundTitle = true;
        continue;
      }
    }

    const secMatch = line.match(SECTION_RE);
    if (secMatch) {
      ensureSection(secMatch[1].trim());
      continue;
    }

    const taskMatch = line.match(TASK_LINE_RE);
    if (taskMatch) {
      if (!currentSection) {
        ensureSection('Inbox');
      }
      const done = taskMatch[2].toLowerCase() === 'x';
      const parsed = parseTaskText(taskMatch[3], now);
      const task = {
        id: makeId('task'),
        title: parsed.title || taskMatch[3].trim(),
        done,
        tags: parsed.tags,
        priority: parsed.priority,
        due: parsed.due,
        doneDate: done ? parsed.doneDate : null,
        notes: [],
      };
      currentSection.tasks.push(task);
      currentTask = task;
      continue;
    }

    // Indented note line under the most recent task
    if (currentTask && /^\s{2,}(?:[-*]\s+)?(.+)$/.test(line)) {
      const noteMatch = line.match(/^\s{2,}(?:[-*]\s+)?(.+)$/);
      if (noteMatch && noteMatch[1].trim()) {
        currentTask.notes.push(noteMatch[1].trim());
        continue;
      }
    }

    if (line.trim() === '') {
      currentTask = null;
      if (!currentSection && foundTitle && preamble.length > 0) {
        preamble.push('');
      }
      continue;
    }

    currentTask = null;
    if (!currentSection) {
      preamble.push(line);
    } else {
      currentSection.extraLines.push(line);
    }
  }

  // Trim trailing blank lines from preamble
  while (preamble.length > 0 && preamble[preamble.length - 1] === '') {
    preamble.pop();
  }

  return {
    title,
    preamble,
    sections,
  };
}

export function serializeTodoMarkdown(doc) {
  const out = [];
  const title = (doc.title || 'Personal Tasks').trim();
  out.push(`# ${title}`);

  if (Array.isArray(doc.preamble) && doc.preamble.length > 0) {
    out.push('');
    for (const line of doc.preamble) {
      out.push(line);
    }
  }

  const sections = Array.isArray(doc.sections) ? doc.sections : [];
  for (const sec of sections) {
    out.push('');
    out.push(`## ${sec.name.trim()}`);
    if (Array.isArray(sec.extraLines) && sec.extraLines.length > 0) {
      for (const extra of sec.extraLines) {
        out.push(extra);
      }
    }
    if (Array.isArray(sec.tasks)) {
      for (const task of sec.tasks) {
        out.push(formatTaskLine(task));
      }
    }
  }

  return `${out.join('\n')}\n`;
}
