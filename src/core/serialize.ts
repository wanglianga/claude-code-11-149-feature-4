/**
 * 源工程文件序列化：Rat 以 {__rat_rational__, n: 分子十进制串, d: 分母十进制串}
 * 精确落盘；读入时原样还原为 bigint 有理数，不经过任何浮点。
 */
import { Rat, RAT_MARKER } from './rat';
import type { ProjectDoc } from './model';

export function serializeDoc(doc: ProjectDoc): string {
  return JSON.stringify(doc, null, 2);
}

function ratReviver(_key: string, value: unknown): unknown {
  if (value !== null && typeof value === 'object' && RAT_MARKER in (value as object)) {
    return Rat.fromJSON(value);
  }
  return value;
}

/** 解析源工程 JSON；分数精确还原。结构完整性由 rebuildAndVerify 校验。 */
export function parseDoc(json: string): ProjectDoc {
  const data = JSON.parse(json, ratReviver) as ProjectDoc;
  if (!data || typeof data !== 'object') throw new Error('工程文件不是 JSON 对象');
  if (data.format !== 'rational-subdivision-project') {
    throw new Error(`无法识别的工程格式: ${String(data.format)}`);
  }
  return data;
}

/** 深拷贝工程（经精确 JSON 往返，Rat 保持为 Rat 实例）。 */
export function cloneDoc<T>(doc: T): T {
  return JSON.parse(JSON.stringify(doc), ratReviver) as T;
}

/** 生成下载用的源文件名。 */
export function sourceFileName(doc: ProjectDoc): string {
  const safe = doc.name.replace(/[^\w一-龥-]+/g, '_').slice(0, 40) || 'project';
  return `${safe}.rational-subdivision.json`;
}
