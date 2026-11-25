import type { MixtapeEntry } from '../../api/types';

const TIME = String.raw`\d{1,3}:\d{2}(?::\d{2})?`;
const LEAD = new RegExp(String.raw`^[\[(]?(${TIME})[\])]?(?:\s*[-–—]\s*${TIME}(?!\d))?\s*[-–—:|.]?\s*(.+)$`);
const TRAIL = new RegExp(String.raw`^(.+?)\s*[-–—:|]?\s*[\[(](${TIME})[\])]\s*$|^(.+?)\s+[-–—]?\s*(${TIME})\s*$`);
const NUMBERING = /^\s*\d{1,3}[.)]\s+/;

/** "m:ss" or "h:mm:ss" to seconds; null when malformed. */
export function parseTime(text: string): number | null {
  const m = /^\s*(\d{1,3}):([0-5]\d)(?::([0-5]\d))?\s*$/.exec(text);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (m[3] === undefined) return a * 60 + b;
  return a * 3600 + b * 60 + Number(m[3]);
}

/** Tidies typed times on blur: "345" -> "3:45", "3.45" -> "3:45", "10203" -> "1:02:03". Leaves anything else alone. */
export function normalizeTime(text: string): string {
  const t = text.trim();
  const dotted = /^(\d{1,3})[.,;](\d{2})(?:[.,;](\d{2}))?$/.exec(t);
  if (dotted) return [dotted[1], dotted[2], dotted[3]].filter(Boolean).join(':');
  const bare = /^\d{3,6}$/.exec(t);
  if (bare) {
    const d = t.padStart(t.length > 4 ? 6 : 4, '0');
    const sec = d.slice(-2);
    const min = d.slice(-4, -2);
    const hr = d.slice(0, -4);
    return hr ? `${Number(hr)}:${min}:${sec}` : `${Number(min)}:${sec}`;
  }
  return text;
}

function splitName(raw: string): { artist: string | null; title: string } {
  const text = raw.replace(/^[\s\-–—:|.]+|[\s\-–—:|]+$/g, '').trim();
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(text);
  return m ? { artist: (m[1] ?? '').trim(), title: (m[2] ?? '').trim() } : { artist: null, title: text };
}

/** Pulls timestamp lines out of a pasted video description. Handles the formats in docs/API.md. */
export function parseDescription(text: string): MixtapeEntry[] {
  const out: MixtapeEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const stripped = line.replace(NUMBERING, '').trim();
    if (!stripped) continue;
    let time: string | undefined;
    let name: string | undefined;
    const lead = LEAD.exec(stripped);
    if (lead) {
      time = lead[1];
      name = lead[2];
    } else {
      const trail = TRAIL.exec(stripped);
      if (trail) {
        time = trail[2] ?? trail[4];
        name = trail[1] ?? trail[3];
      }
    }
    const start = time === undefined ? null : parseTime(time);
    if (start === null || !name) continue;
    const { artist, title } = splitName(name);
    if (title) out.push({ start, artist, title });
  }
  return out;
}
