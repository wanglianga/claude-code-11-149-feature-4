/**
 * IndexedDB 工程存储：
 *  - projects 仓库：命名工程记录（完整精确源 JSON）；
 *  - meta 仓库：autosave-current 等键值（重开后恢复上次现场）。
 * 纯浏览器 API；Node 验证时由 fake-indexeddb 提供全局实现。
 */
import { serializeDoc, parseDoc } from '../core/serialize';
import { rebuildAndVerify } from '../core/topology';
import type { ProjectDoc } from '../core/model';

const DB_NAME = 'rational-subdivision-workbench';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_META = 'meta';
export const AUTOSAVE_KEY = 'autosave-current';

export interface SavedProjectRecord {
  id: string;
  name: string;
  docJson: string;
  savedAt: string;
}

export interface ProjectMetaListItem {
  id: string;
  name: string;
  savedAt: string;
  revision: number;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        const store = db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
        store.createIndex('savedAt', 'savedAt');
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
  });
}

function tx<T>(storeName: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const txn = db.transaction(storeName, mode);
        const req = run(txn.objectStore(storeName));
        req.onsuccess = () => {
          resolve(req.result);
          db.close();
        };
        req.onerror = () => {
          reject(req.error ?? new Error('IndexedDB 事务失败'));
          db.close();
        };
      }),
  );
}

/** 保存（upsert）一份工程源文档。 */
export async function saveProjectDoc(doc: ProjectDoc, savedAt: string = new Date().toISOString()): Promise<SavedProjectRecord> {
  const record: SavedProjectRecord = {
    id: doc.id,
    name: doc.name,
    docJson: serializeDoc(doc),
    savedAt,
  };
  await tx(STORE_PROJECTS, 'readwrite', (store) => store.put(record));
  return record;
}

export async function listSavedProjects(): Promise<ProjectMetaListItem[]> {
  const all = await tx<SavedProjectRecord[]>(STORE_PROJECTS, 'readonly', (store) => store.getAll() as IDBRequest<SavedProjectRecord[]>);
  return all
    .map((r) => {
      try {
        const doc = parseDoc(r.docJson);
        return { id: r.id, name: r.name, savedAt: r.savedAt, revision: doc.revision };
      } catch {
        return { id: r.id, name: r.name, savedAt: r.savedAt, revision: -1 };
      }
    })
    .sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
}

export async function loadSavedProject(id: string): Promise<ProjectDoc | null> {
  const rec = await tx<SavedProjectRecord | undefined>(STORE_PROJECTS, 'readonly', (store) => store.get(id) as IDBRequest<SavedProjectRecord | undefined>);
  if (!rec) return null;
  const doc = parseDoc(rec.docJson);
  // 独立重建环/边并验覆盖；调用方据 report 决定是否可用
  rebuildAndVerify(doc);
  return doc;
}

export async function deleteSavedProject(id: string): Promise<void> {
  await tx(STORE_PROJECTS, 'readwrite', (store) => store.delete(id));
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await tx(STORE_META, 'readwrite', (store) => store.put(value, key));
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return tx<T | undefined>(STORE_META, 'readonly', (store) => store.get(key) as IDBRequest<T | undefined>);
}

/** 自动保存当前工程草稿（精确源 JSON），供重开恢复。 */
export async function autosaveDoc(doc: ProjectDoc): Promise<void> {
  await setMeta(AUTOSAVE_KEY, { docJson: serializeDoc(doc), savedAt: new Date().toISOString() });
}

/** 重开时恢复自动保存的工程；失败返回 null（由调用方回退到初始工程）。 */
export async function loadAutosave(): Promise<ProjectDoc | null> {
  const meta = await getMeta<{ docJson: string; savedAt: string }>(AUTOSAVE_KEY);
  if (!meta?.docJson) return null;
  const doc = parseDoc(meta.docJson);
  rebuildAndVerify(doc);
  return doc;
}
