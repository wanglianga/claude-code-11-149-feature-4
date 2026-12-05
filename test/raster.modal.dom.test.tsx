// @vitest-environment jsdom
/**
 * 栅格弹窗 DOM 接线测试：真实 App → 打开「面积栅格导出」→ 载入 x+y=1 样例 →
 * 运行 2×2 栅格 → 统计/完成提示渲染；随后源工程改名使 revision 前进，
 * 弹窗必须把旧覆盖标记为 stale（拖边/撤销/刷新后的失效语义）；Esc/关闭可用。
 * 几何正确性由 test/raster.test.ts 与 scripts/recompute-raster.py 保证。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import App from '../src/App';
import { workbench } from '../src/store/workbench';

class ResizeObserverMock {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('RasterModal DOM 接线', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverMock;
    // jsdom 未安装 canvas 包：getContext 会打 “Not implemented” 噪声；桩为 null，
    // 组件对无 2d 上下文已有守卫（统计/JSON/交互逻辑不依赖 canvas 渲染）。
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    workbench.jobRunner.invalidate();
    vi.restoreAllMocks();
  });

  it('打开栅格弹窗、运行 x+y=1 2×2 并显示统计；revision 前进后旧覆盖失效；可关闭', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { await sleep(80); });

    const openBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('面积栅格导出'),
    );
    expect(openBtn).toBeTruthy();
    await act(async () => { openBtn!.click(); await sleep(60); });
    expect(container.textContent).toContain('栅格规格');

    const scenarioBtn = [...container.querySelectorAll<HTMLButtonElement>('.raster-scenario-row button')].find((b) =>
      b.textContent?.includes('x+y=1'),
    );
    expect(scenarioBtn).toBeTruthy();
    await act(async () => { scenarioBtn!.click(); await sleep(60); });

    const runBtn = [...container.querySelectorAll<HTMLButtonElement>('.raster-run-row button')].find((b) =>
      b.textContent?.includes('运行面积栅格化'),
    );
    expect(runBtn).toBeTruthy();
    await act(async () => { runBtn!.click(); await sleep(1200); });

    const text = container.textContent ?? '';
    expect(text).toContain('栅格完成');
    expect(text).toContain('驻留量：稀疏覆盖记录');
    // 2×2 样例的赢家与混色来自分数（统计区无异常）
    expect(text).toContain('每像素分数和精确为 1');

    // 源 revision 前进（等价于一次拖边提交/撤销/刷新恢复后的新版本）
    await act(async () => {
      workbench.setProjectName('栅格 DOM 测试改名');
      await sleep(80);
    });
    expect(container.textContent).toContain('旧覆盖已先失效');
    // stale 时导出按钮禁用
    const exportAll = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('全套文件'));
    expect(exportAll?.disabled).toBe(true);

    const closeBtn = [...container.querySelectorAll('.modal-head button[aria-label="关闭"]')].pop() as HTMLButtonElement;
    expect(closeBtn).toBeTruthy();
    await act(async () => { closeBtn.click(); await sleep(60); });
    expect(container.querySelector('.raster-modal')).toBeNull();
  }, 30000);
});
