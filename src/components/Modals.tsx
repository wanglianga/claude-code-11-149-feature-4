/**
 * 弹窗：IndexedDB 已存工程列表（打开/删除）与 35 项交付核验结果。
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  listSavedProjects,
  deleteSavedProject,
  loadSavedProject,
  type ProjectMetaListItem,
} from '../store/idb';
import { workbench } from '../store/workbench';
import type { CheckResult } from '../core/verification';

function ModalShell({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function SavedProjectsModal({ open, onClose, onOpened }: { open: boolean; onClose: () => void; onOpened: () => void }) {
  const [items, setItems] = useState<ProjectMetaListItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setItems(await listSavedProjects());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  if (!open) return null;

  const openProject = async (id: string) => {
    setBusyId(id);
    try {
      const doc = await loadSavedProject(id);
      if (!doc) throw new Error('记录不存在或已损坏');
      workbench.loadDoc(doc, `从 IndexedDB 打开工程「${doc.name}」`);
      onOpened();
      onClose();
    } catch (e) {
      setError(`打开失败：${(e as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (id: string) => {
    setBusyId(id);
    try {
      await deleteSavedProject(id);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <ModalShell title="IndexedDB 已存工程" onClose={onClose}>
      <p className="muted small">工程源文件（精确分数 + 拓扑 + 审计所需身份）保存在浏览器本地 IndexedDB，不上传任何服务器。</p>
      {error && <p className="inline-error">{error}</p>}
      {items.length === 0 && <p className="empty-hint">还没有命名保存的工程。点击顶部「保存 IDB」把当前工程写入。</p>}
      <ul className="saved-list">
        {items.map((p) => (
          <li key={p.id}>
            <div>
              <strong>{p.name}</strong>
              <div className="mono small muted">{p.id} · revision {p.revision} · {new Date(p.savedAt).toLocaleString()}</div>
            </div>
            <div className="saved-actions">
              <button type="button" className="btn btn-primary btn-sm" disabled={busyId === p.id} onClick={() => openProject(p.id)}>打开</button>
              <button type="button" className="btn btn-danger btn-sm" disabled={busyId === p.id} onClick={() => remove(p.id)}>删除</button>
            </div>
          </li>
        ))}
      </ul>
    </ModalShell>
  );
}

export function VerifyModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [results, setResults] = useState<CheckResult[] | null>(null);
  const [running, setRunning] = useState(false);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    if (!open) return;
    setResults(null);
    setStale(false);
    setRunning(true);
    void workbench.runVerification().then((r) => {
      setRunning(false);
      if (r === null) setStale(true);
      else setResults(r);
    });
  }, [open]);

  if (!open) return null;
  const passed = results?.filter((r) => r.pass).length ?? 0;
  const total = results?.length ?? 0;

  return (
    <ModalShell title="交付核验（精确几何 · 规定场景 · 失败用例 · 往返）" onClose={onClose} wide>
      {running && <p className="verify-running">正在运行 35 项检查（含有理探针覆盖与 IndexedDB 之外的核心断言）…</p>}
      {stale && (
        <p className="inline-error">核验期间文档发生了新版本变更：旧作业结果已按版本守卫丢弃，不会回填。请再次点击核验。</p>
      )}
      {results && (
        <>
          <div className={`verify-summary ${passed === total ? 'ok' : 'bad'}`}>
            {passed === total ? `✓ 全部 ${total} 项核心检查通过` : `${passed}/${total} 项通过`}
            <span className="muted small">
              应用内核验为 {total} 项核心断言；命令行 <code>npm run verify</code> 另含 4 项 IndexedDB 往返，合计 35 项；<code>npm test</code> 运行全部单元与 DOM 交互测试
            </span>
          </div>
          <ul className="check-list">
            {results.map((c, i) => (
              <li key={i} className={c.pass ? 'check-pass' : 'check-fail'}>
                <details>
                  <summary>
                    <span className="check-mark">{c.pass ? 'PASS' : 'FAIL'}</span>
                    <span>{c.name}</span>
                  </summary>
                  <p className="check-detail">{c.detail}</p>
                </details>
              </li>
            ))}
          </ul>
        </>
      )}
    </ModalShell>
  );
}
