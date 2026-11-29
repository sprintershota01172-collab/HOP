/**
 * 1年分の内訳（家計のゆとりの「内訳」ページ）。
 * 項目ごとの金額（detail 付きの計算）を、収入・支出の種類ごとに年の合計と月平均でまとめ、
 * 一時的なもの（頭金・入学金・満期金など）には印を付ける。前の年との差（余りへの影響）も出す。
 */
import { isOnceIncome, isOnceSpend } from './health';
import type { IncomeOwner, PartCat, SimResult } from './simulate';
import type { Yen } from './types';
import { ymYear } from './ym';

export interface YBItem {
  key: string;
  label: string;
  /** 年の合計 */
  total: Yen;
  /** 月平均（年の合計 ÷ その年の月数） */
  month: Yen;
  /** 一時的なもの（月平均の収入・支出には入れない） */
  once: boolean;
  owner?: IncomeOwner;
  /** 値を変える入力画面 */
  sheet: string;
  props?: Record<string, string>;
}

export type YBGroupKey = 'income' | 'living' | 'housing' | 'education' | 'insurance' | 'other' | 'saving' | 'fundPaid';

export interface YBGroup {
  key: YBGroupKey;
  label: string;
  items: YBItem[];
  /** 一時的なものを除いた合計（年・月平均） */
  total: Yen;
  month: Yen;
  /** 一時的なものの合計（年） */
  once: Yen;
}

export interface YBDiff {
  key: string;
  label: string;
  group: YBGroupKey;
  /** 余り（月平均）への影響。収入が増えた・支出が減ったら + */
  effect: Yen;
}

export interface YearBreak {
  year: number;
  months: number;
  groups: YBGroup[];
  /** 前の年（ない場合は null） */
  prevYear: number | null;
  /** 前の年からの変化（一時的なものを除く。影響の大きい順） */
  diffs: YBDiff[];
}

export const YB_LABEL: Record<YBGroupKey, string> = {
  income: '収入',
  living: '生活費',
  housing: '住宅費',
  education: '教育費',
  insurance: '保険',
  other: 'ローン・その他',
  saving: '積立・投資',
  fundPaid: '積立から払った支出',
};
const ORDER: YBGroupKey[] = ['income', 'living', 'housing', 'education', 'insurance', 'other', 'saving', 'fundPaid'];

/** その年の月（行の番号） */
function monthsOf(sim: SimResult, year: number): number[] {
  const out: number[] = [];
  sim.rows.forEach((r, i) => {
    if (ymYear(r.ym) === year) out.push(i);
  });
  return out;
}

const isOnce = (p: { cat: PartCat; key: string; once?: boolean }) => (p.cat === 'income' ? isOnceIncome(p) : isOnceSpend(p) || (p.cat === 'saving' && !!p.once));

export function yearBreakdown(sim: SimResult, year: number): YearBreak | null {
  const parts = sim.parts;
  const idx = monthsOf(sim, year);
  if (!parts || !idx.length) return null;
  const n = idx.length;
  const prevIdx = monthsOf(sim, year - 1);
  const by = new Map<YBGroupKey, YBItem[]>();
  // 前の年との差。給与の「時短」のように同じ項目が分かれているものはまとめる（キーの先頭2つで）
  const dm = new Map<string, YBDiff & { raw: number }>();
  for (const p of parts) {
    const g = p.cat as YBGroupKey;
    let v = 0;
    for (const i of idx) v += p.v[i];
    const once = isOnce(p);
    if (Math.round(v) !== 0) {
      const list = by.get(g) ?? [];
      list.push({ key: p.key, label: p.label, total: Math.round(v), month: Math.round(v / n), once, owner: p.owner, sheet: p.sheet, props: p.props });
      by.set(g, list);
    }
    // 前の年との差（毎月の項目だけ。積立・積立から払った支出は余りに関係しないので除く）
    if (prevIdx.length && !once && g !== 'saving' && g !== 'fundPaid') {
      let pv = 0;
      for (const i of prevIdx) pv += p.v[i];
      const d = v / n - pv / prevIdx.length;
      const k = `${g}:${p.key.split(':').slice(0, 2).join(':')}`;
      const cur = dm.get(k);
      const e = g === 'income' ? d : -d;
      if (cur) {
        cur.raw += e;
        if (p.label.length < cur.label.length) cur.label = p.label;
      } else dm.set(k, { key: k, label: p.label, group: g, effect: 0, raw: e });
    }
  }
  const groups: YBGroup[] = [];
  for (const key of ORDER) {
    const items = (by.get(key) ?? []).sort((a, b) => Number(a.once) - Number(b.once) || b.total - a.total);
    if (!items.length) continue;
    const reg = items.filter((x) => !x.once).reduce((a, x) => a + x.total, 0);
    groups.push({ key, label: YB_LABEL[key], items, total: reg, month: Math.round(reg / n), once: items.filter((x) => x.once).reduce((a, x) => a + x.total, 0) });
  }
  const diffs: YBDiff[] = [...dm.values()]
    .map(({ raw, ...x }) => ({ ...x, effect: Math.round(raw) }))
    .filter((x) => Math.abs(x.effect) >= 1000)
    .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect));
  return { year, months: n, groups, prevYear: prevIdx.length ? year - 1 : null, diffs };
}
