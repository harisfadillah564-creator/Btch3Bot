/**
 * Penyimpanan state bot: Cloudflare KV bila tersedia, fallback ke memori
 * isolate untuk CLI/lokal atau saat binding KV belum dipasang.
 */

const KV_MIN_TTL_SECONDS = 60;

function errorMessage(exc) {
  return exc instanceof Error ? exc.message : String(exc);
}

export function createStateStore(kv = null) {
  const persistent = Boolean(
    kv &&
      typeof kv.get === "function" &&
      typeof kv.put === "function" &&
      typeof kv.delete === "function",
  );
  const memory = new Map();

  async function get(key) {
    if (persistent) {
      try {
        return await kv.get(key);
      } catch (exc) {
        console.log(`WARN: gagal baca KV: ${errorMessage(exc)}`);
      }
    }
    return memory.has(key) ? memory.get(key) : null;
  }

  async function put(key, value, { expirationTtl } = {}) {
    memory.set(key, value);
    if (!persistent) return;
    const options = {};
    if (Number.isFinite(Number(expirationTtl))) {
      options.expirationTtl = Math.max(
        KV_MIN_TTL_SECONDS,
        Math.trunc(Number(expirationTtl)),
      );
    }
    try {
      await kv.put(key, value, options);
    } catch (exc) {
      console.log(`WARN: gagal tulis KV: ${errorMessage(exc)}`);
    }
  }

  async function remove(key) {
    memory.delete(key);
    if (!persistent) return;
    try {
      await kv.delete(key);
    } catch (exc) {
      console.log(`WARN: gagal hapus KV: ${errorMessage(exc)}`);
    }
  }

  return { persistent, get, put, delete: remove };
}
