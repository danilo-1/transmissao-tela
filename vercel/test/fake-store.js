// Imita o Runtime Cache do Vercel, para testar duas instâncias da função dividindo o mesmo cache.
export function fakeStore() {
  const data = new Map();
  return {
    writes: 0,
    async get(k) {
      const e = data.get(k);
      return e && e.until > Date.now() ? structuredClone(e.v) : null;
    },
    async set(k, v, { ttl }) {
      this.writes++;
      data.set(k, { v: structuredClone(v), until: Date.now() + ttl * 1000 });
    },
    async delete(k) {
      data.delete(k);
    },
  };
}
