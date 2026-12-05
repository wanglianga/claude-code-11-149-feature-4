import { describe, it, expect, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import {
  saveProjectDoc,
  listSavedProjects,
  loadSavedProject,
  deleteSavedProject,
  autosaveDoc,
  loadAutosave,
} from '../src/store/idb';
import { runCanonicalChain } from '../src/core/scenario';

describe('IndexedDB 工程持久化', () => {
  beforeEach(async () => {
    // fake-indexeddb 每个测试文件共享库；清理记录
    const list = await listSavedProjects();
    for (const p of list) await deleteSavedProject(p.id);
  });

  it('保存 → 列表 → 读回重建 → 自动保存 → 删除 全往返', async () => {
    const chain = runCanonicalChain();
    await saveProjectDoc(chain.doc);
    const list = await listSavedProjects();
    expect(list.some((p) => p.id === chain.doc.id)).toBe(true);

    const loaded = await loadSavedProject(chain.doc.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.regions).toHaveLength(3);
    expect(loaded!.vertices['V-MW'].x.toString()).toBe('9/2');

    await autosaveDoc(chain.doc);
    const auto = await loadAutosave();
    expect(auto!.revision).toBe(chain.doc.revision);

    await deleteSavedProject(chain.doc.id);
    const after = await listSavedProjects();
    expect(after.some((p) => p.id === chain.doc.id)).toBe(false);
  });
});
