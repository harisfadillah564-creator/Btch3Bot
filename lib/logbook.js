/**
 * Parsing hasil generasi AI menjadi tiga kolom laporan Monev.
 */

const HEADING_RE =
  /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:\d+[.)]\s*)?(?:\*\*|__)?\s*(Uraian Aktivitas|Pembelajaran(?:\s+yang\s+(?:Didapat|Diperoleh))?|Kendala(?:\s+yang\s+Dialami)?)\s*(?:\*\*|__)?\s*:?\s*$/i;

function headingKey(line) {
  const match = HEADING_RE.exec(line);
  if (!match) return null;
  const label = match[1].toLowerCase();
  if (label.startsWith("uraian")) return "activity";
  if (label.startsWith("pembelajaran")) return "lesson";
  return "obstacle";
}

export function parseLogbook(text) {
  const buckets = { activity: [], lesson: [], obstacle: [] };
  let current = null;
  for (const raw of String(text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")) {
    if (/^`{3,}/.test(raw.trim())) continue;
    const key = headingKey(raw);
    if (key) {
      current = key;
      continue;
    }
    if (current !== null) buckets[current].push(raw);
  }
  const values = {};
  for (const [key, parts] of Object.entries(buckets)) {
    values[key] = parts.join("\n").trim();
  }
  return values;
}
