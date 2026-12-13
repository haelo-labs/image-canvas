// The page session holds a random encryption key for this project. IndexedDB
// contains only encrypted records. Neither store has access to AI credentials.
import { bytes } from './raster.ts'

const bucket = 'projects'
const maxAge = 24 * 60 * 60 * 1000
type Handle = { id: string; secret: string; reconnect: boolean; pending: boolean }
type RecordData = { iv: Uint8Array<ArrayBuffer>; data: Blob; saved?: number }
export type Attach = (identity: object, value: () => Promise<Blob>) => string
export type Read = <T extends object>(id: string, decode: (blob: Blob) => Promise<T>) => Promise<T>

function complete(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('Storage unavailable'))
  })
}

function remove(store: IDBObjectStore, id: string) {
  store.delete(id)
  store.delete(IDBKeyRange.bound([id], [id, []]))
}

async function database() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('image-canvas-recovery', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(bucket).createIndex('saved', 'saved')
    request.onerror = request.onblocked = () => reject(new Error('Storage unavailable'))
    request.onsuccess = () => resolve(request.result)
  })
  db.onversionchange = () => db.close()
  // Closing a tab removes its secret. Sweep abandoned ciphertext on later visits.
  const tx = db.transaction(bucket, 'readwrite')
  const store = tx.objectStore(bucket)
  const expired = store.index('saved').getAllKeys(IDBKeyRange.upperBound(Date.now() - maxAge))
  expired.onsuccess = () => expired.result.forEach(id => remove(store, String(id)))
  await complete(tx)
  return db
}

async function read(db: IDBDatabase, id: IDBValidKey) {
  const tx = db.transaction(bucket)
  const request = tx.objectStore(bucket).get(id)
  await complete(tx)
  if (!request.result) throw new Error('Missing recovery data')
  return request.result as RecordData
}

function importSecret(handle: Handle) {
  return crypto.subtle.importKey('raw', bytes(handle.secret), 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function seal(key: CryptoKey, id: string, value: Blob): Promise<RecordData> {
  // Don't attempt an unbounded allocation for an original camera file.
  if (value.size > 100 * 1024 * 1024) throw new Error('Recovery asset too large')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const additionalData = new TextEncoder().encode(id)
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, await value.arrayBuffer())
  return { iv, data: new Blob([data]) }
}

async function unseal(key: CryptoKey, id: string, { iv, data }: RecordData) {
  const additionalData = new TextEncoder().encode(id)
  return new Blob([await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, await data.arrayBuffer())])
}

// Serialize writes, coalesce rapid edits, and invalidate any work still
// encoding when the user replaces a document or chooses Start fresh.
export function createRecovery(slot = 'image-canvas:recovery:' + location.pathname) {
  let db: Promise<IDBDatabase> | undefined
  const open = () => db ??= database().catch(error => { db = undefined; throw error })
  let handle: Handle | undefined
  let files = new WeakMap<object, string>()
  let saved = new Set<string>()
  let savedAt = 0
  let writing = Promise.resolve()
  let revision = 0

  function clear() {
    revision++
    const id = handle?.id
    handle = undefined
    files = new WeakMap()
    saved = new Set()
    savedAt = 0
    try { sessionStorage.removeItem(slot) } catch { /* Storage is disabled. */ }
    if (!id) return Promise.resolve()
    return open().then(db => {
      const tx = db.transaction(bucket, 'readwrite')
      remove(tx.objectStore(bucket), id)
      return complete(tx)
    })
  }

  async function restore<T>(load: (text: string, read: Read) => Promise<T>, reload = true) {
    let raw: string | null
    try {
      // A new tab can inherit a copy of the opener's sessionStorage. It
      // must never reopen, overwrite or delete the other tab's project.
      if (!reload) sessionStorage.removeItem(slot)
      raw = sessionStorage.getItem(slot)
    } catch { return }
    if (!raw) {
      void open().catch(() => {})
      return
    }
    const token: Handle = JSON.parse(raw)
    if (!token.id || !token.secret) throw new Error('Invalid recovery handle')
    handle = token
    const db = await open()
    const key = await importSecret(token)
    const record = await read(db, token.id)
    const header = await unseal(key, token.id, record)
    savedAt = record.saved ?? 0
    const { snapshot, ids } = JSON.parse(await header.text()) as { snapshot: string; ids: string[] }
    saved = new Set(ids)
    const result = await load(snapshot, async (id, decode) => {
      if (!saved.has(id)) throw new Error('Unknown asset')
      const value = await decode(await unseal(key, id, await read(db, [token.id, id])))
      files.set(value, id)
      return value
    })
    const reconnect = token.reconnect
    token.reconnect = false
    sessionStorage.setItem(slot, JSON.stringify(token))
    return { result, reconnect, pending: token.pending }
  }

  function save(snapshot: (attach: Attach) => string, reconnect: boolean) {
    const version = ++revision
    try {
      if (!handle) handle = {
        id: crypto.randomUUID(), secret: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
        reconnect, pending: true,
      }
      handle.reconnect = reconnect
      handle.pending = true
      sessionStorage.setItem(slot, JSON.stringify(handle))
    } catch (error) { return Promise.reject(error) }
    const token = handle
    const current = () => handle === token && revision === version
    const write = async () => {
      if (!current()) return
      const assets = new Map<string, () => Promise<Blob>>()
      const text = snapshot((identity, value) => {
        let id = files.get(identity)
        if (!id) files.set(identity, id = crypto.randomUUID())
        assets.set(id, value)
        return id
      })
      const db = await open()
      const key = await importSecret(token)
      // Another tab may have swept this project while it was inactive.
      const expired = Date.now() - savedAt >= maxAge
      const additions = new Map<string, RecordData>()
      for (const [id, value] of assets) {
        if (handle !== token) return
        if (expired || !saved.has(id)) additions.set(id, await seal(key, id, await value()))
      }
      const header = await seal(key, token.id, new Blob([JSON.stringify({ snapshot: text, ids: [...assets.keys()] })]))
      if (handle !== token) return
      // Commit the new snapshot and its assets together. A failed quota check
      // must leave the preceding snapshot recoverable.
      const tx = db.transaction(bucket, 'readwrite')
      const store = tx.objectStore(bucket)
      const now = Date.now()
      store.put({ ...header, saved: now }, token.id)
      for (const [id, value] of additions) store.put(value, [token.id, id])
      for (const id of saved) if (!assets.has(id)) store.delete([token.id, id])
      await complete(tx)
      if (handle !== token) return
      savedAt = now
      saved = new Set(assets.keys())
      if (current()) {
        token.pending = false
        sessionStorage.setItem(slot, JSON.stringify(token))
      }
    }
    const result = writing.then(write)
    writing = result.catch(() => {})
    return result
  }

  return { save, restore, clear }
}
