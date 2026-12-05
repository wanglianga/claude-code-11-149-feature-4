/**
 * UI 渲染冒烟（无需浏览器）：用 react-dom/server 渲染 App 初始界面，
 * 捕获组件树渲染期的类型/引用/ hooks 错误。交互逻辑由 core 的 35 项检查覆盖。
 * 运行：npm run smoke
 */
import { renderToString } from 'react-dom/server';
import App from '../src/App';

const html = renderToString(<App />);
const mustContain = [
  '有理平面分区编辑台',
  '区域清单',
  '审计 / 关系',
  '折线分区',
  '合并',
  '基准演练',
  '交付核验',
  '面积栅格导出',
  '保存 IDB',
  '导出 JSON',
  '全域地块',
  '12×6',
];
const missing = mustContain.filter((s) => !html.includes(s));
console.log(`SSR 渲染输出 ${html.length} 字符`);
if (missing.length > 0) {
  console.error('缺少关键 UI 文本:', missing.join('、'));
  process.exitCode = 1;
} else {
  console.log('SSR_SMOKE: OK（全部关键界面文本存在）');
}
