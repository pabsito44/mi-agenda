// =====================================================================
// Mi Agenda — punto de extensión para sincronización en la nube
//
// Hoy la app funciona 100 % local. Este módulo define la interfaz que
// deberá implementar un adaptador de nube en el futuro (por ejemplo un
// servidor propio, Supabase, Firebase, iCloud vía CloudKit JS, etc.).
// No se conecta a ningún servicio externo.
//
// Un adaptador debe implementar:
//   async push(changes)  -> envía { tasks: [...], orders: [...] }
//   async pull(since)    -> devuelve { tasks: [...], orders: [...] } modificados desde `since`
//
// El algoritmo de sincronización (syncNow) ya está escrito:
//   1. Toma los registros locales con updatedAt > lastSyncAt (incluye borrados).
//   2. Los envía con push().
//   3. Trae los remotos con pull() y los fusiona: gana el updatedAt más reciente.
// =====================================================================
import { STORES, getAll, putMany, getMeta, setMeta, mergeRecords, nowISO } from './db.js';

let adapter = null; // sin adaptador: sincronización desactivada

export function setSyncAdapter(a) { adapter = a; }
export function isSyncEnabled() { return !!adapter; }

export async function syncNow() {
  if (!adapter) return { skipped: true };
  const since = (await getMeta('lastSyncAt')) || '';
  const startedAt = nowISO();
  const changes = {};
  for (const s of STORES) changes[s] = (await getAll(s)).filter((r) => (r.updatedAt || '') > since);
  await adapter.push(changes);
  const remote = await adapter.pull(since);
  for (const s of STORES) {
    if (Array.isArray(remote[s])) await putMany(s, mergeRecords(await getAll(s), remote[s]));
  }
  await setMeta('lastSyncAt', startedAt);
  return { pushed: changes, pulled: remote };
}
