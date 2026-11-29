import React, { useState } from 'react';
import { HEALTH, healthSpan, type HealthLevel } from '../../engine/health';
import { ymMonth } from '../../engine/ym';
import { Kpi } from '../components/bits';
import { HEALTH_LABEL } from '../components/charts';
import { Sheet } from '../components/Sheet';
import { yen } from '../format';
import { Icon } from '../icons';
import { useHappenings } from '../screens/FP';
import { useStore } from '../store';
import type { SheetProps } from './plan';

/** その年の家計のゆとり（緑・黄・赤）の理由と数字。前後の年に切り替えられる */
export function YearHealthSheet({ close, props }: SheetProps) {
  const s = useStore();
  const list = s.vm?.fp?.health ?? [];
  const [year, setYearState] = useState<number>(Number(props.year) || list[0]?.year || 0);
  const i = list.findIndex((x) => x.year === year);
  const h = list[i];
  const setYear = (y: number) => {
    setYearState(y);
    s.setViewYear(y);
  };
  const happen = useHappenings(year);
  if (!h) {
    return (
      <Sheet title="家計のゆとり" onClose={close} short>
        <div className="empty">この年のデータがありません</div>
      </Sheet>
    );
  }
  const span = healthSpan(list, year);
  const spanText = span && span.to > span.from ? `${span.from}〜${span.to}年の${span.to - span.from + 1}年間` : 'この年だけ';
  // 次に色が変わる年（ゆとりの年なら次に黄・赤になる年、黄・赤の年ならその状態が終わる年）
  const jump = h.level === 'ok' ? list.find((x) => x.year > year && x.level !== 'ok') : span ? list.find((x) => x.year > span.to) : undefined;
  const jumpText = !jump ? null : h.level === 'ok' ? `次に「${HEALTH_LABEL[jump.level]}」になる年` : `「${HEALTH_LABEL[jump.level]}」に変わる年`;
  return (
    <Sheet
      title={`${year}年の家計のゆとり`}
      onClose={close}
      short
      className="hl-sheet"
      head={
        <span className="minipager">
          <button disabled={i <= 0} onClick={() => setYear(list[i - 1].year)} aria-label="前の年">
            <Icon name="left" />
          </button>
          <button disabled={i >= list.length - 1} onClick={() => setYear(list[i + 1].year)} aria-label="次の年">
            <Icon name="right" />
          </button>
        </span>
      }
    >
      <div className={`hl-hero hl-${h.level}`}>
        <i className="hl-dot" />
        <b>{HEALTH_LABEL[h.level]}</b>
        <span className="micro grow ellipsis">{spanText}{h.retired ? '・老後' : ''}</span>
      </div>
      <div className="hl-reasons">
        {h.reasons.map((r, k) => (
          <div key={k} className="hl-r">
            <i className={`hl-dot hl-${r.level}`} />
            <span>{r.text}</span>
          </div>
        ))}
      </div>
      <PrevDiff year={year} />
      <div className="card grid2 hl-nums">
        <Kpi label="収入（月平均）" v={h.income} sub="給与・手当など（臨時を除く）" />
        <Kpi label="支出（月平均）" v={h.spend} sub="生活費・住宅・教育・保険など" />
        <Kpi label="余り（月平均）" v={h.surplus} sign sub={h.rate != null ? `収入 − 支出。収入の${Math.round(h.rate * 100)}%` : '収入 − 支出'} />
        {h.retired ? (
          <Kpi label="年末の資産" v={h.assets} sub={h.runway != null ? `いまのペースで約${Math.round(h.runway)}年分` : '取り崩さずに暮らせる'} />
        ) : (
          <Kpi
            label="現金がいちばん少ない月"
            v={h.cashMin}
            sub={`${ymMonth(h.cashMinYM)}月・生活費の${h.cashMonths != null ? Math.floor(h.cashMonths * 10) / 10 : '−'}か月分`}
          />
        )}
      </div>
      {happen.length > 0 && (
        <div className="happen hide-short" title={happen.map((x) => x.text).join('、')}>
          <Icon name={happen[0].icon} />
          <span className="ellipsis">この年: {happen.map((x) => x.text).join('、')}</span>
        </div>
      )}
      <div className="row hl-actions">
        <button className="btn primary grow" onClick={() => s.open({ kind: 'yearBreak', props: { year } })}>
          <Icon name="coins" />
          内訳を見る
        </button>
        {jump && jumpText && (
          <button className="btn grow" onClick={() => setYear(jump.year)} aria-label={`${jumpText}: ${jump.year}年`}>
            <span className={`hl-dot hl-${jump.level}`} />
            {jump.year}年へ
          </button>
        )}
      </div>
    </Sheet>
  );
}

/** 前の年からの変化（色が変わった年は、何が変わったかを出す） */
function PrevDiff({ year }: { year: number }) {
  const s = useStore();
  const fp = s.vm?.fp;
  const h = fp?.health.find((x) => x.year === year);
  const p = fp?.health.find((x) => x.year === year - 1);
  const b = fp?.breaks.find((x) => x.year === year);
  if (!h || !p || !b) return null;
  const top = b.diffs.slice(0, 2);
  const changed = p.level !== h.level;
  return (
    <div className={`hl-prev${changed ? ' changed' : ''}`}>
      <div className="micro">
        前年（{year - 1}年）は<i className={`hl-dot hl-${p.level}`} />
        <b>{HEALTH_LABEL[p.level]}</b>
        。余り（月平均）は <b className={`num ${h.surplus - p.surplus < 0 ? 'neg' : 'pos'}`}>{yen(h.surplus - p.surplus, { sign: true })}</b>
      </div>
      {top.length > 0 && (
        <div className="hl-diffs">
          {top.map((d) => (
            <span key={d.key} className="ellipsis">
              {d.label} <b className={`num ${d.effect < 0 ? 'neg' : 'pos'}`}>{yen(d.effect, { sign: true })}</b>
            </span>
          ))}
        </div>
      )}
      {h.onceIncome > 0 && <div className="micro">臨時の収入 {yen(h.onceIncome)} は月平均に入れていません</div>}
    </div>
  );
}

/** 判定のものさし */
export function rule(retired: boolean, rm: number): string {
  const L = (k: HealthLevel) => HEALTH_LABEL[k];
  return retired
    ? `老後は年金などで足りない分を資産から払う前提で判定。${L('tight')}＝資産が尽きる・生活費${rm}か月分を下回る／${L('warn')}＝いまのペースだと${HEALTH.warnRunway}年以内に資産が尽きる`
    : `頭金・入学費用・イベントなどの一時的な支出は月平均から除き、現金の減り方で見ます。${L('tight')}＝月平均で赤字・現金が生活費${rm}か月分（予備資金）を下回る／${L('warn')}＝余りが収入の${HEALTH.warnRate * 100}%未満・ボーナスのない月が赤字・現金が${rm * HEALTH.warnReserve}か月分未満・積立まで入れると現金が減る`;
}

/** 1年分の全項目の内訳（大きく表示）。年の合計 ⇄ 月平均を切り替えられる */
export function YearBreakSheet({ close, props }: SheetProps) {
  const s = useStore();
  const fp = s.vm?.fp;
  const years = fp?.breaks.map((b) => b.year) ?? [];
  const [year, setYearState] = useState<number>(Number(props.year) || years[0] || 0);
  const [unit, setUnit] = useState<'month' | 'total'>('month');
  const b = fp?.breaks.find((x) => x.year === year);
  const h = fp?.health.find((x) => x.year === year);
  const i = years.indexOf(year);
  const setYear = (y: number) => {
    setYearState(y);
    s.setViewYear(y);
  };
  if (!b || !h) {
    return (
      <Sheet title="内訳" onClose={close}>
        <div className="empty">この年のデータがありません</div>
      </Sheet>
    );
  }
  const v = (x: { total: number; month: number }) => (unit === 'month' ? x.month : x.total);
  const k = unit === 'month' ? 1 : b.months;
  const inc = b.groups.find((g) => g.key === 'income');
  const spendGroups = b.groups.filter((g) => ['living', 'housing', 'education', 'insurance', 'other'].includes(g.key));
  const saving = b.groups.find((g) => g.key === 'saving');
  const fundPaid = b.groups.find((g) => g.key === 'fundPaid');
  const onceItems = b.groups.flatMap((g) => (g.key === 'saving' || g.key === 'fundPaid' ? [] : g.items.filter((x) => x.once).map((x) => ({ ...x, g: g.key }))));
  const open = (sheet: string, p?: Record<string, string>) => sheet && s.open({ kind: sheet, props: p ?? {} });
  return (
    <Sheet
      title={`${year}年の内訳`}
      onClose={close}
      head={
        <span className="minipager">
          <button disabled={i <= 0} onClick={() => setYear(years[i - 1])} aria-label="前の年">
            <Icon name="left" />
          </button>
          <button disabled={i >= years.length - 1} onClick={() => setYear(years[i + 1])} aria-label="次の年">
            <Icon name="right" />
          </button>
        </span>
      }
    >
      <div className="yb-top">
        <div className="row between">
          <span className={`hl-chip hl-${h.level}`} style={{ marginLeft: 0 }}>
            <i />
            {HEALTH_LABEL[h.level]}
          </span>
          <div className="seg yb-unit" role="group" aria-label="表示の単位">
            <button type="button" aria-pressed={unit === 'month' ? 'true' : 'false'} onClick={() => setUnit('month')}>
              月平均
            </button>
            <button type="button" aria-pressed={unit === 'total' ? 'true' : 'false'} onClick={() => setUnit('total')}>
              年の合計
            </button>
          </div>
        </div>
        <div className="yb-eq">
          <div>
            <span>収入</span>
            <b className="num">{yen(h.income * k)}</b>
          </div>
          <div>
            <span>支出</span>
            <b className="num">−{yen(h.spend * k)}</b>
          </div>
          <div className="sum">
            <span>余り</span>
            <b className={`num ${h.surplus < 0 ? 'neg' : 'pos'}`}>{yen(h.surplus * k, { sign: true })}</b>
          </div>
        </div>
        <div className="micro">臨時の収入・支出（頭金・入学金・満期金など）は、上の計算に入れず下に分けています{unit === 'month' ? `。月平均は年の合計 ÷ ${b.months}か月` : ''}</div>
      </div>
      <div className="yb-scroll" tabIndex={0} aria-label={`${year}年の全項目`}>
        {b.prevYear != null && b.diffs.length > 0 && (
          <section className="yb-sec">
            <h3>
              前年（{b.prevYear}年）からの変化<small>余り（月平均）への影響</small>
            </h3>
            {b.diffs.map((d) => (
              <div key={d.key} className="yb-row">
                <span className="grow">{d.label}</span>
                <b className={`num ${d.effect < 0 ? 'neg' : 'pos'}`}>{yen(d.effect, { sign: true })}</b>
              </div>
            ))}
          </section>
        )}
        {inc && (
          <section className="yb-sec">
            <h3>
              収入<b className="num">{yen(v(inc))}</b>
            </h3>
            {inc.items.filter((x) => !x.once).map((x) => (
              <Line key={x.key} label={x.label} v={v(x)} onClick={() => open(x.sheet, x.props)} />
            ))}
          </section>
        )}
        {spendGroups.map((g) => (
          <section key={g.key} className="yb-sec">
            <h3>
              {g.label}
              <b className="num">−{yen(v(g))}</b>
            </h3>
            {g.items.filter((x) => !x.once).map((x) => (
              <Line key={x.key} label={x.label} v={-v(x)} onClick={() => open(x.sheet, x.props)} />
            ))}
          </section>
        ))}
        {onceItems.length > 0 && (
          <section className="yb-sec once">
            <h3>
              臨時の収入・支出<small>年の合計。月平均には入れない</small>
            </h3>
            {onceItems.map((x) => (
              <Line key={`${x.g}:${x.key}`} label={x.label} v={x.g === 'income' ? x.total : -x.total} onClick={() => open(x.sheet, x.props)} />
            ))}
          </section>
        )}
        {saving && (
          <section className="yb-sec">
            <h3>
              積立・投資<small>余りから回すお金</small>
              <b className="num">{yen(unit === 'month' ? Math.round((saving.total + saving.once) / b.months) : saving.total + saving.once)}</b>
            </h3>
            {saving.items.map((x) => (
              <Line key={x.key} label={x.label} v={v(x)} plain onClick={() => open(x.sheet, x.props)} />
            ))}
          </section>
        )}
        {fundPaid && (
          <section className="yb-sec">
            <h3>
              積立から払った支出<small>年の合計。現金は減らない</small>
            </h3>
            {fundPaid.items.map((x) => (
              <Line key={x.key} label={x.label} v={x.total} plain onClick={() => open(x.sheet, x.props)} />
            ))}
          </section>
        )}
        <section className="yb-sec">
          <h3>{h.retired ? '資産と予備資金' : '現金と予備資金'}</h3>
          <p className="yb-note">
            <b>予備資金</b>とは、病気・失業・急な修理などに備えて、いつでも使える現金として残しておきたい額です。このアプリでは「毎月かかる支出（生活費・住宅費・教育費・保険・ローン。積立やイベントは除く）× {h.reserveMonths}か月」を目安にしています（月数は前提条件で変えられます）。
          </p>
          <div className="yb-row">
            <span className="grow">毎月かかる支出（{ymMonth(h.cashMinYM)}月）</span>
            <b className="num">{yen(h.need)}</b>
          </div>
          <div className="yb-row">
            <span className="grow">予備資金の目安（× {h.reserveMonths}か月）</span>
            <b className="num">{yen(h.reserve)}</b>
          </div>
          {h.retired ? (
            <div className="yb-row">
              <span className="grow">年末の資産（現金・積立・投資）</span>
              <b className="num">{yen(h.assets)}</b>
            </div>
          ) : (
            <div className="yb-row">
              <span className="grow">現金がいちばん少ない月（{ymMonth(h.cashMinYM)}月）</span>
              <b className={`num ${h.cashMin < h.reserve ? 'neg' : ''}`}>{yen(h.cashMin)}</b>
            </div>
          )}
        </section>
        <section className="yb-sec">
          <h3>判定のものさし</h3>
          <p className="yb-note">{rule(h.retired, h.reserveMonths)}</p>
        </section>
      </div>
    </Sheet>
  );
}

function Line({ label, v, plain, onClick }: { label: string; v: number; plain?: boolean; onClick: () => void }) {
  return (
    <button className="yb-row yb-item" onClick={onClick}>
      <span className="grow">{label}</span>
      <b className={`num ${plain ? '' : v < 0 ? 'neg' : ''}`}>{plain ? yen(v) : v < 0 ? `−${yen(-v)}` : yen(v)}</b>
    </button>
  );
}
