/**
 * Helper perbandingan string constant-time yang portabel (Node.js + Workers).
 */

const encoder = new TextEncoder();

export function constantTimeEqual(provided, expected) {
  const a = encoder.encode(String(provided ?? ""));
  const b = encoder.encode(String(expected ?? ""));
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    diff |= (a[index] || 0) ^ (b[index] || 0);
  }
  return diff === 0;
}
