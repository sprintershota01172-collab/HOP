import { bonusSpec, buildSchedule, ratePath, type LoanSchedule } from './loan';
import { ACQUISITION_TAX, ASSUME, CHILD_ALLOWANCE, DEDUCTION, CHILD_LIVING, EDU_JUKU, EDU_LUNCH, EDU_MEXT, EDU_UNIV, JUKU_FROM_GRADE, LEAVE, LUNCH_RELIEF_FROM, eduOutside } from './reference';
import { FUKUSHOKU_EXEMPT_BELOW, NATIONAL, nurseryFee, REGIONS, residentIncomeTax, type RegionInfo } from './region';
import { annuityPayment } from './loan';
import type { Resolved, RPerson } from './resolve';
import { deductibleTaxParts, deductionLimit, evalAgeAt, giftTax, marginalTaxRate, propertyTaxParts, saleGainTax } from './tax';
import type { Child, EnergyClass, Investment, LoanTerms, Rate, Yen, YM } from './types';
import { ageAt, elemStartFY, firstMarchAfterAge, gradeAt, toYM, ymMonth, ymYear } from './ym';

/** 購入する住宅（物件または予算から作った仮の住宅） */
export interface HouseModel {
  label: string;
  price: Yen;
  misc: Yen;
  kind: 'detached' | 'mansion';
  newBuild: boolean;
  landPrice: Yen;
  buildingPrice: Yen;
  floorArea: number | null;
  landArea: number | null;
  energy: EnergyClass;
  /** 不動産取得税（購入の半年後に払う。諸費用を割合や手入力で決めた場合は0＝諸費用に含む） */
  acqTax: Yen;
  /** 借入額で変わる諸費用（融資手数料など）をまだ misc に含めていない */
  loanCost: boolean;
  /** 固定資産税の手入力（年）。null = 推計 */
  propertyTaxAnnual: Yen | null;
  insuranceAnnual: Yen;
  /** 修繕積立相当、またはマンションの管理費＋修繕積立金（月・物価で増える） */
  maintenanceMonthly: Yen;
  parkingMonthly: Yen;
}

export interface Purchase {
  house: HouseModel;
  /** 借入額 */
  loan: Yen;
  /** 充当自己資金 = 住宅取得総額 − 借入額 */
  down: Yen;
  ym: YM;
  terms: LoanTerms;
}

export interface Scenario {
  key: string;
  /** 変動金利（固定期間後を含む）の上昇幅 */
  rateDelta: Rate;
  /** 購入後の勤労収入の倍率（0.9 = 1割減） */
  incomeFactor: number;
  inflationDelta: Rate;
  returnRate: Rate;
}

export interface MonthRow {
  ym: YM;
  // 収入
  salary: Yen;
  bonus: Yen;
  benefit: Yen;
  pension: Yen;
  allowance: Yen;
  otherIncome: Yen;
  retireBonus: Yen;
  deduction: Yen;
  gift: Yen;
  // 支出
  living: Yen;
  /** 住宅費の合計 = rent + upkeep + loanPayment */
  housing: Yen;
  /** 家賃（購入前と移行期間） */
  rent: Yen;
  /** 住宅維持費（固定資産税・都市計画税・火災地震保険・修繕積立・管理費・駐車場） */
  upkeep: Yen;
  housingOnce: Yen;
  loanPayment: Yen;
  /** loanPayment のうちボーナス返済分 */
  loanBonus: Yen;
  loanInterest: Yen;
  education: Yen;
  /** education のうち一時的な費用（大学の入学費用） */
  educationOnce: Yen;
  insurance: Yen;
  debt: Yen;
  otherExpense: Yen;
  // 資産の移動
  contrib: Yen;
  /** 目的別の積立（旅行など。支出の時期から逆算して毎月積み立てる） */
  fundIn: Yen;
  /** 積立から払った支出（旅行など。現金からは払わない） */
  fundOut: Yen;
  /** 毎月の貯金（先取り）。現金のまま残すので現金の増減は変わらない */
  saveIn: Yen;
  withdraw: Yen;
  autoWithdraw: Yen;
  gain: Yen;
  invTax: Yen;
  // 残高（月末）
  cash: Yen;
  invest: Yen;
  /** 目的別の積立の残高（月末） */
  fund: Yen;
  /** 現金のうち、先取りで貯金した額の累計 */
  saved: Yen;
  loanBalance: Yen;
  /** 毎月かかる支出（予備資金の基準）。入学費用・ボーナス返済などの一時的な支出は含めない */
  need: Yen;
}

export type WarningCode = 'nisaAnnual' | 'nisaLifetime' | 'idecoLocked' | 'cashShort';
export interface SimWarning {
  code: WarningCode;
  ym: YM;
  detail: string;
}

export interface SimResult {
  start: YM;
  end: YM;
  rows: MonthRow[];
  schedule: LoanSchedule | null;
  purchase: Purchase | null;
  warnings: SimWarning[];
  /** 購入月の行インデックス（購入なしは -1） */
  pIndex: number;
  retireIndex: number;
  /** 項目ごとの金額（detail を指定したときだけ） */
  parts?: Part[];
  /** 家を売却した月（sale を指定し、売却の予定があるときだけ） */
  soldYM?: YM;
  /** 人ごとの毎月の勤労収入と働き方（detail を指定したときだけ） */
  work?: Partial<Record<IncomeOwner, WageMonth[]>>;
}

/** 家の参考評価額（土地はそのまま、建物は耐用年数で減る。最低1割） */
export function homeValueAt(house: HouseModel, years: number): Yen {
  const life = house.kind === 'mansion' ? 47 : 30;
  return Math.round(house.landPrice + house.buildingPrice * Math.max(0.1, 1 - years / life));
}
/** 売却時の費用（仲介手数料・登記など）の目安 */
export const SALE_COST_RATE = 0.04;

export const incomeOf = (r: MonthRow): Yen =>
  r.salary + r.bonus + r.benefit + r.pension + r.allowance + r.otherIncome + r.retireBonus + r.deduction + r.gift;
export const spendOf = (r: MonthRow): Yen =>
  r.living + r.housing + r.housingOnce + r.education + r.insurance + r.debt + r.otherExpense;

const aprilsBetween = (from: YM, to: YM): number => {
  // from < 4月 <= to となる4月の回数
  if (to <= from) return 0;
  let n = 0;
  for (let y = ymYear(from); y <= ymYear(to); y++) {
    const ap = toYM(y, 4);
    if (ap > from && ap <= to) n++;
  }
  return n;
};

interface InvState {
  src: Investment;
  bal: number;
  basis: number;
  unlockYM: YM;
}

/** 教育費の内訳（childMonth の parts のキー） */
export const EDU_PART_LABEL = {
  nursery: '保育料',
  school: '学校の費用',
  lunch: '給食費',
  afterSchool: '学童保育',
  outside: '習い事・家庭学習',
  juku: '塾',
  univ: '大学の学費',
  away: '仕送り',
  other: 'その他の教育費',
  entrance: '大学の入学費用',
} as const;
export type EduPart = keyof typeof EDU_PART_LABEL;

/** 子供の生活費の内訳（childLivingOf の lv のキー） */
export const CHILD_LIVING_LABEL = { food: '食費', wear: '衣類・日用品', misc: '医療・携帯・おこづかい', leisure: 'レジャー・行事' } as const;
export type ChildLivingPart = keyof typeof CHILD_LIVING_LABEL;

/**
 * 子供1人のその月の生活費（物価補正前の今の価値・月額）。0〜6歳は年齢、小学生以降は学年で、食費・衣類・日用品は標準生計費・家計調査、そのほかは子育て費用の調査の平均（reference.ts の CHILD_LIVING）。
 * 大学生は高3と同じ（自宅外で仕送りがある場合は0。仕送りは教育費に入れる）。
 */
export function childLivingOf(c: Child, m: YM, scale = 1): Record<ChildLivingPart, number> {
  const z = { food: 0, wear: 0, misc: 0, leisure: 0 };
  if (m < c.birthYM) return z;
  const g = gradeAt(c.birthYM, m);
  const univEnd = 12 + (c.univ === 'none' ? 0 : c.univYears);
  let row: (typeof CHILD_LIVING)[number] | null = null;
  if (g <= 0) row = CHILD_LIVING[Math.min(6, Math.max(0, Math.floor((m - c.birthYM) / 12)))];
  else if (g <= 12) row = CHILD_LIVING[6 + g];
  else if (g <= univEnd && c.univAwayMonthly <= 0) row = CHILD_LIVING[18];
  if (!row) return z;
  const k = scale / 12;
  return { food: row.food * k, wear: (row.clothes + row.goods) * k, misc: (row.medical + row.phone + row.allowance) * k, leisure: (row.events + row.leisure) * k };
}

/** 子供1人のその月の教育費と生活費加算（物価補正前の今の価値） */
/** 子供の費用の計算に使う、その月の世帯の状況 */
export interface ChildCtx {
  region: RegionInfo | null;
  /** 父母の市町村民税所得割額の合計（保育料の階層・副食費の免除に使う） */
  incomeTax: number;
  /** 上の兄弟のうち、同じ月に保育園・幼稚園などに通っている人数 */
  preschoolOrder: number;
  /** 上の兄弟の人数 */
  birthOrder: number;
}

/** 0〜2歳の保育料（月額）と、どう決めたか */
export function nurseryMonthlyOf(c: Child, ctx: ChildCtx | null): { fee: number; how: string } {
  if (c.nurseryMonthly != null) return { fee: c.nurseryMonthly, how: '入力した額' };
  const reg = ctx?.region;
  if (!reg || !ctx) return { fee: ASSUME.nurseryMonthly, how: '仮置き（地域を選ぶと市の保育料表で計算）' };
  const b = nurseryFee(reg, ctx.incomeTax);
  let fee = b.fee;
  let tag = '';
  if (reg.nursery.second === 'free' && ctx.birthOrder >= 1) {
    fee = 0;
    tag = '・第2子以降は無料';
  } else if (reg.nursery.second === 'half' && ctx.preschoolOrder >= 2) {
    fee = 0;
    tag = '・3人目は無料';
  } else if (reg.nursery.second === 'half' && ctx.preschoolOrder === 1) {
    fee = Math.round(fee / 2);
    tag = '・2人目は半額';
  }
  return { fee, how: `${reg.name}の${b.code}階層（世帯の所得割 約${Math.round(ctx.incomeTax).toLocaleString('ja-JP')}円）${tag}` };
}

export function childMonth(c: Child, m: YM, childLiving: Resolved['plan']['assumptions']['childLiving'], scale = 1, ctx: ChildCtx | null = null): { edu: Yen; living: Yen; once: Yen; parts: Partial<Record<EduPart, number>>; lv: Record<ChildLivingPart, number> } {
  const parts: Partial<Record<EduPart, number>> = {};
  void childLiving;
  const lv = childLivingOf(c, m, scale);
  if (m < c.birthYM) return { edu: 0, living: 0, once: 0, parts, lv };
  const add = (k: EduPart, v: number) => {
    if (v) parts[k] = (parts[k] ?? 0) + v;
  };
  const g = gradeAt(c.birthYM, m);
  const univEnd = 12 + (c.univ === 'none' ? 0 : c.univYears);
  // 習い事・家庭学習（学校外活動費から学習塾費を除いた分）と塾は別々に。入力があればその額、空欄なら統計平均
  // 塾は中学生から（入力した塾代も中1から高3まで）
  const lessons = (stage: keyof typeof EDU_MEXT, choice: 'public' | 'private') => (c.lessonsMonthly != null ? c.lessonsMonthly : (EDU_MEXT[stage][choice].outside - EDU_JUKU[stage][choice].avg) / 12);
  const juku = (stage: keyof typeof EDU_MEXT, choice: 'public' | 'private', gi: number) => {
    if (g < JUKU_FROM_GRADE) return 0;
    if (c.jukuMonthly != null) return c.jukuMonthly;
    return (eduOutside(stage, choice, gi) - (EDU_MEXT[stage][choice].outside - EDU_JUKU[stage][choice].avg)) / 12;
  };
  const living = lv.food + lv.wear + lv.misc + lv.leisure;
  if (g <= -3) {
    const months = m - c.birthYM;
    if (c.nurseryUse && months >= c.nurseryStartAge * 12) add('nursery', nurseryMonthlyOf(c, ctx).fee);
  } else if (g <= 0) {
    if (c.kinder !== 'none') {
      const row = EDU_MEXT.kinder[c.kinder];
      add('school', row.school / 12);
      add('outside', lessons('kinder', c.kinder));
    } else {
      // 保育園など: 保育料は無償化で0円、給食費（主食費＋副食費）は実費。所得割57,700円未満なら副食費は免除
      if (c.nurseryUse) {
        const exempt = ctx ? ctx.incomeTax < FUKUSHOKU_EXEMPT_BELOW : false;
        const meal = ctx?.region ? ctx.region.preschoolMeal.monthly - (exempt ? ctx.region.preschoolMeal.fukushoku : 0) : exempt ? 0 : NATIONAL.preschoolMeal;
        add('lunch', meal);
      }
      add('outside', lessons('kinder', 'public'));
    }
  } else if (g <= 12) {
    const sk = g <= 6 ? 'elem' : g <= 9 ? 'middle' : 'high';
    const choice = g <= 6 ? c.elem : g <= 9 ? c.middle : c.high;
    const row = EDU_MEXT[sk][choice];
    if (choice === 'public' && g <= 6) {
      // 公立小: 給食費は2026年4月から国の負担軽減（月5,200円まで）で保護者負担0円
      add('school', (row.school - EDU_LUNCH.elemPublic) / 12);
      if (m < LUNCH_RELIEF_FROM) add('lunch', EDU_LUNCH.elemPublic / 12);
    } else if (choice === 'public' && g <= 9) {
      add('school', (row.school - EDU_LUNCH.middlePublic) / 12);
      add('lunch', (ctx?.region ? ctx.region.middleLunch.annual : NATIONAL.middleLunch) / 12);
    } else {
      add('school', row.school / 12);
    }
    add('outside', lessons(sk, choice));
    add('juku', juku(sk, choice, sk === 'middle' ? g - 7 : sk === 'high' ? g - 10 : 0));
    if (c.afterSchool && g >= 1 && g <= 3) add('afterSchool', c.afterSchoolMonthly ?? (ctx?.region?.afterSchool.annual ?? 0) / 12);
  } else if (g <= univEnd) {
    const u = EDU_UNIV[c.univ as Exclude<typeof c.univ, 'none'>];
    add('univ', u.annual / 12);
    add('away', c.univAwayMonthly);
    add('outside', c.lessonsMonthly ?? 0);
  }
  if (g >= -2 && g <= univEnd) add('other', c.otherAnnual / 12);
  // 大学の入学費用（受験料・併願校納付金を含む）は高3の2月に計上（一時的な支出）
  let once = 0;
  if (c.univ !== 'none') {
    const fy12 = elemStartFY(c.birthYM) + 11;
    if (m === toYM(fy12 + 1, 2)) once = EDU_UNIV[c.univ].entrance;
  }
  add('entrance', once);
  const edu = Object.values(parts).reduce((t, v) => t + (v ?? 0), 0);
  return { edu, living, once, parts, lv };
}

/** イベントが起きる月（start〜end の範囲） */
export function eventMonths(e: { pattern: string; startYM: YM; endYM: YM | null; everyYears: number }, start: YM, end: YM): YM[] {
  const out: YM[] = [];
  if (e.pattern === 'once') {
    if (e.startYM >= start && e.startYM <= end) out.push(e.startYM);
  } else if (e.pattern === 'repeat') {
    const every = Math.max(1, e.everyYears) * 12;
    const last = Math.min(end, e.endYM ?? end);
    for (let m = e.startYM; m <= last; m += every) if (m >= start) out.push(m);
  }
  return out;
}

/** 児童手当（月額） */
export function childAllowance(children: Child[], m: YM): Yen {
  const counted = children
    .filter((c) => m >= c.birthYM && m <= firstMarchAfterAge(c.birthYM, 22))
    .sort((x, y) => x.birthYM - y.birthYM);
  let sum = 0;
  counted.forEach((c, i) => {
    if (m > firstMarchAfterAge(c.birthYM, 18)) return;
    if (i >= 2) sum += CHILD_ALLOWANCE.third;
    else sum += ageAt(c.birthYM, m) < 3 ? CHILD_ALLOWANCE.under3 : CHILD_ALLOWANCE.over3;
  });
  return sum;
}

/**
 * from から m までの昇給の倍率（毎年4月に反映）。
 * 昇給が続く年齢（raiseUntilAge）を決めた場合、その年齢になった後の4月からは raiseAfter（横ばい・減少）で変わる
 */
export function raiseFactor(p: Pick<RPerson, 'raise' | 'raiseUntilAge' | 'raiseAfter' | 'birthYM'>, from: YM, m: YM): number {
  if (m <= from) return 1;
  if (p.raiseUntilAge == null) return Math.pow(1 + p.raise, aprilsBetween(from, m));
  // 「45歳まで昇給」= 45歳の間に迎える4月までは昇給。4月 a が「a < (その年齢+1)歳になる月」なら昇給、以降は raiseAfter
  const reach = p.birthYM + (p.raiseUntilAge + 1) * 12;
  const up = reach - 1 > from ? aprilsBetween(from, Math.min(m, reach - 1)) : 0;
  const after = aprilsBetween(Math.max(from, reach - 1), m);
  return Math.pow(1 + p.raise, up) * Math.pow(1 + p.raiseAfter, after);
}

/** その月の基本の手取り月収・賞与（収入の変化の予定と昇給率を反映） */
export function baseIncome(r: Resolved, p: RPerson, m: YM): { net: number; bonus: number } {
  let from = r.start, net = p.net, bonus = p.bonus;
  let bonusFrom = r.start;
  for (const c of p.changes) {
    if (c.ym > m) break;
    from = c.ym;
    net = c.net;
    if (c.bonus != null) {
      bonus = c.bonus;
      bonusFrom = c.ym;
    }
  }
  return { net: net * raiseFactor(p, from, m), bonus: bonus * raiseFactor(p, bonusFrom, m) };
}

/** その月の働き方: フルタイム・時短・育休（産休を含む）・定年後の再雇用・働いていない */
export type WorkState = 'full' | 'short' | 'leave' | 'rehire' | 'off';

/** 本人の勤労収入（給与・給付）と、その月の勤務割合・働き方 */
function workIncome(r: Resolved, p: RPerson, m: YM): { salary: number; benefit: number; ratio: number; state: WorkState } {
  // 定年後の再雇用（給付・時短の対象外。手取りは入力した額のまま）
  if (m >= p.retireYM) return p.rehire && m < p.rehire.untilYM ? { salary: p.rehire.net, benefit: 0, ratio: 1, state: 'rehire' } : { salary: 0, benefit: 0, ratio: 0, state: 'off' };
  if (p.net <= 0 && !p.changes.length) return { salary: 0, benefit: 0, ratio: 0, state: 'off' };
  const base = baseIncome(r, p, m).net;
  if (base <= 0) return { salary: 0, benefit: 0, ratio: 0, state: 'off' };
  const plan = r.plan;
  const benefitsOn = plan.assumptions.leaveBenefits;
  const mine = plan.work.filter((w) => w.owner === p.id);
  // 育休中は時短より優先（同じ月に時短の予定が重なっても、育休として計算する）
  const leaves = mine.filter((w) => w.type === 'leave');
  const leaveAt = (t: YM) => leaves.filter((w) => t >= w.startYM && t < w.startYM + w.months).sort((a, b) => a.startYM - b.startYM);
  const cur = leaveAt(m);
  if (cur.length) {
    if (!benefitsOn) return { salary: 0, benefit: 0, ratio: 0, state: 'leave' };
    // 重なる・続けて登録した育休は1つの育休として、最初の月から数える（給付率の切り替え・産休の3か月）
    let s0 = m;
    while (s0 > m - 120 && leaveAt(s0 - 1).length) s0--;
    const first = leaveAt(s0)[0];
    const payRate = cur.find((w) => w.payRate != null)?.payRate;
    // カット率を決めた場合: 手取りのその割合を、期間を通して受け取る
    if (payRate != null) return { salary: 0, benefit: base * Math.max(0, Math.min(1, payRate)), ratio: 0, state: 'leave' };
    const idx = m - s0;
    let benefit: number;
    if (first.maternity && idx < 3) {
      benefit = (base * LEAVE.maternityRate) / LEAVE.netRatio;
    } else {
      const j = first.maternity ? idx - 3 : idx;
      const rate = j < 6 ? LEAVE.leaveRateFirst : LEAVE.leaveRateLater;
      const cap = j < 6 ? LEAVE.capFirst : LEAVE.capLater;
      benefit = Math.min((base * rate) / LEAVE.netRatio, cap);
      if (j === 0) {
        // 出生後休業支援給付: 両親とも育休（配偶者が無収入・単身の場合は不要）
        const other = r.people.find((q) => q.id !== p.id);
        const otherLeave = plan.work.some((x) => x.owner !== p.id && x.type === 'leave');
        if (!other || other.net <= 0 || otherLeave) benefit += ((base * LEAVE.postBirthTopUp) / LEAVE.netRatio) * (28 / 30);
      }
    }
    return { salary: 0, benefit, ratio: 0, state: 'leave' };
  }
  let ratio = 1;
  let benefit = 0;
  let state: WorkState = 'full';
  for (const w of mine) {
    if (w.type === 'short' && m >= w.startYM && (w.endYM == null || m <= w.endYM)) {
      ratio = Math.min(ratio, Math.max(0, Math.min(1, w.ratio)));
      if (ratio < 1) state = 'short';
      const child = w.childId ? plan.children.find((c) => c.id === w.childId) : null;
      if (benefitsOn && child && m >= child.birthYM && ageAt(child.birthYM, m) < 2) {
        benefit = Math.max(benefit, Math.min(base * ratio * LEAVE.shortTimeTopUp, base - base * ratio));
      }
    }
  }
  return { salary: base * ratio, benefit, ratio, state };
}

/** 1人の、ある月の勤労収入（物価上昇率に関係しない） */
export interface WageMonth {
  /** フルタイムの場合の手取り月収（昇給・収入の変化を反映。カット率の基準） */
  base: number;
  salary: number;
  benefit: number;
  bonus: number;
  /** 勤務割合（1 = フルタイム、0 = 育休・退職） */
  ratio: number;
  state: WorkState;
}

const wageCache = new WeakMap<Resolved, Map<string, WageMonth[]>>();

/**
 * 1人の毎月の勤労収入（給与・育休や時短の給付・賞与）と働き方。開始月から終了月まで。
 * 賞与は直近6か月の勤務割合の平均を掛ける（育休・時短の期間の賞与は減る）
 */
export function wageSeries(r: Resolved, p: RPerson): WageMonth[] {
  let byId = wageCache.get(r);
  if (!byId) {
    byId = new Map();
    wageCache.set(r, byId);
  }
  const hit = byId.get(p.id);
  if (hit) return hit;
  const spread = !!r.plan[p.id === 'self' ? 'self' : 'spouse']?.bonusSpread;
  const hist: number[] = [];
  const out: WageMonth[] = [];
  for (let m = r.start; m <= r.end; m++) {
    const w = workIncome(r, p, m);
    hist.push(w.ratio);
    if (hist.length > 6) hist.shift();
    const mon = ymMonth(m);
    const bonusNow = m < p.retireYM ? baseIncome(r, p, m).bonus : 0;
    let bonus = 0;
    if ((spread || mon === 6 || mon === 12) && bonusNow > 0) {
      const window = [...hist];
      while (window.length < 6) window.unshift(1);
      const avg = window.reduce((s, v) => s + v, 0) / 6;
      bonus = (bonusNow / (spread ? 12 : 2)) * avg;
    }
    out.push({ base: w.state === 'off' ? 0 : w.state === 'rehire' ? w.salary : baseIncome(r, p, m).net, salary: w.salary, benefit: w.benefit, bonus, ratio: w.ratio, state: w.state });
  }
  byId.set(p.id, out);
  return out;
}

/** 月の収支の内訳のカテゴリ（FP画面の円グラフと同じ） */
export type PartCat = 'income' | 'living' | 'housing' | 'education' | 'insurance' | 'saving' | 'other' | 'fundPaid';

/** 項目ごとの毎月の金額（丸める前）。FP画面の内訳表示に使う */
export interface Part {
  cat: PartCat;
  key: string;
  label: string;
  /** 値を変える入力画面 */
  sheet: string;
  props?: Record<string, string>;
  /** 一時的な支出・収入（購入時の頭金、入学費用、退職金など） */
  once?: boolean;
  /** 購入後の勤労収入（シナリオの収入倍率を掛ける） */
  work?: boolean;
  /** 誰の収入か（給与・賞与・給付・年金・退職金など）。世帯の収入（児童手当・控除など）は未設定 */
  owner?: IncomeOwner;
  v: number[];
}

/** 収入の持ち主（本人・配偶者） */
export type IncomeOwner = 'self' | 'spouse';

class Parts {
  map = new Map<string, Part>();
  constructor(readonly n: number) {}
  add(i: number, cat: PartCat, key: string, label: string, value: number, meta?: Partial<Pick<Part, 'sheet' | 'props' | 'once' | 'work' | 'owner'>>) {
    if (!value) return;
    const k = `${cat}:${key}`;
    let p = this.map.get(k);
    if (!p) {
      p = { cat, key, label, sheet: meta?.sheet ?? '', props: meta?.props, once: meta?.once, work: meta?.work, owner: meta?.owner, v: new Array<number>(this.n).fill(0) };
      this.map.set(k, p);
    }
    p.v[i] += value;
  }
  list(): Part[] {
    return [...this.map.values()];
  }
}

/** 住宅・シナリオに依存しない月々の値（物価上昇率の違いごとにキャッシュ） */
interface Pre {
  f: number[];
  salary: number[];
  benefit: number[];
  bonus: number[];
  pension: number[];
  retireBonus: number[];
  allowance: number[];
  living: number[];
  education: number[];
  educationOnce: number[];
  insurance: number[];
  debt: number[];
  otherExpense: number[];
  otherIncome: number[];
  fundIn: number[];
  fundOut: number[];
  saveIn: number[];
}

const preCache = new WeakMap<Resolved, Map<number, Pre>>();

/** 住む地域の都市計画税の税率（地域なしは上限の0.3%） */
export const cityPlanRateOf = (key: RegionInfo['key'] | null | undefined) => (key ? REGIONS[key].cityPlanRate : NATIONAL.cityPlanRate);

/**
 * その月の子供ごとの状況（保育料の階層・兄弟の順番）。地域を選んでいない場合も兄弟の順番と所得割は入れる。
 * 所得割は、その年の額面年収（昇給込み・退職後は0）から概算する。
 */
export function householdIncomeTax(r: Resolved, m: YM): number {
  const years = Math.max(0, ymYear(m) - ymYear(r.plan.baseYM));
  // 昇給が止まる年齢を決めた人は、その後の変化も反映する
  const gross = r.people.map((p) => (m < p.retireYM ? p.gross * (p.raiseUntilAge == null ? Math.pow(1 + p.raise, years) : raiseFactor(p, r.plan.baseYM, m)) : 0));
  return gross.reduce((t, g, i) => t + residentIncomeTax(g, gross.length > 1 ? gross[1 - i] : null), 0);
}

export function childCtxs(r: Resolved, m: YM, region: RegionInfo | null): Map<string, ChildCtx> {
  const incomeTax = householdIncomeTax(r, m);
  const kids = [...r.plan.children].sort((x, y) => x.birthYM - y.birthYM);
  const out = new Map<string, ChildCtx>();
  kids.forEach((c, i) => {
    const older = kids.slice(0, i).filter((o) => o.birthYM <= m);
    const preschoolOrder = older.filter((o) => {
      const g = gradeAt(o.birthYM, m);
      if (g > 0) return false;
      return g <= -3 ? o.nurseryUse && m - o.birthYM >= o.nurseryStartAge * 12 : o.nurseryUse || o.kinder !== 'none';
    }).length;
    out.set(c.id, { region, incomeTax, preschoolOrder, birthOrder: older.length });
  });
  return out;
}

function prepare(r: Resolved, inflationDelta: number, rec?: Parts): Pre {
  let byDelta = preCache.get(r);
  if (!byDelta) {
    byDelta = new Map();
    preCache.set(r, byDelta);
  }
  const hit = rec ? undefined : byDelta.get(inflationDelta);
  if (hit) return hit;
  const plan = r.plan;
  const a = plan.assumptions;
  const region = a.region ? REGIONS[a.region] : null;
  const infl = a.inflation + inflationDelta;
  const pensionGrowth = a.inflation + a.pensionAdjust;
  const baseYear = ymYear(r.start);
  const n = r.end - r.start + 1;
  const mk = () => new Array<number>(n).fill(0);
  const pre: Pre = {
    f: mk(), salary: mk(), benefit: mk(), bonus: mk(), pension: mk(), retireBonus: mk(), allowance: mk(),
    living: mk(), education: mk(), educationOnce: mk(), insurance: mk(), debt: mk(), otherExpense: mk(), otherIncome: mk(), fundIn: mk(), fundOut: mk(), saveIn: mk(),
  };
  // 大きな支出のローン: 支払いの月に借入額を差し引き、翌月から元利均等で返す
  const loanPart = (e: (typeof plan.events)[number]) => (e.kind === 'expense' && e.pattern !== 'monthly' && e.loan && e.loan.amount > 0 && e.loan.years > 0 ? e.loan : null);
  const evAmount = (e: (typeof plan.events)[number], ym: YM) => (e.inflate ? e.amount * Math.pow(1 + infl, ymYear(ym) - baseYear) : e.amount);
  const evDebt = new Array<number>(n).fill(0);
  for (const e of plan.events) {
    const L = loanPart(e);
    if (!L) continue;
    for (const ym of eventMonths(e, r.start, r.end)) {
      const borrow = Math.min(L.amount, evAmount(e, ym));
      const nM = Math.round(L.years * 12);
      const pay = Math.round(annuityPayment(borrow, L.rate / 12, nM));
      for (let k = 1; k <= nM; k++) {
        const j = ym + k - r.start;
        if (j < 0 || j >= n) continue;
        evDebt[j] += pay;
        rec?.add(j, 'other', `evloan:${e.id}`, `${e.name}のローン`, pay, { sheet: 'eventEdit', props: { id: e.id, page: 'loan' } });
      }
    }
  }
  // 目的別の積立: 1回だけ・数年ごとの支出を、前回の支払いの翌月（初回は今月）から支払いの前月までに均等に積み立て、積立から払う
  const funded = new Set<string>();
  for (const e of plan.events) {
    if (!e.fund || e.kind !== 'expense' || e.pattern === 'monthly') continue;
    const occ = eventMonths(e, r.start, r.end);
    let from = r.start;
    for (const ym of occ) {
      const months = ym - from;
      if (months > 0) {
        const L = loanPart(e);
        const amount = Math.round(Math.max(0, evAmount(e, ym) - (L ? Math.min(L.amount, evAmount(e, ym)) : 0)));
        const per = Math.floor(amount / months);
        for (let m = from; m < ym; m++) {
          const v = m === ym - 1 ? amount - per * (months - 1) : per;
          pre.fundIn[m - r.start] += v;
          rec?.add(m - r.start, 'saving', `fund:${e.id}`, `${e.name}の積立`, v, { sheet: 'eventEdit', props: { id: e.id } });
        }
        pre.fundOut[ym - r.start] += amount;
        rec?.add(ym - r.start, 'fundPaid', e.id, e.name, amount, { sheet: 'eventEdit', props: { id: e.id }, once: true });
        funded.add(`${e.id}:${ym}`);
      }
      from = ym + 1;
    }
  }
  const wages = new Map(r.people.map((p) => [p.id, wageSeries(r, p)] as const));

  for (let i = 0; i < n; i++) {
    const m = r.start + i;
    const y = ymYear(m);
    const mon = ymMonth(m);
    const f = Math.pow(1 + infl, y - baseYear);
    pre.f[i] = f;

    let salary = 0, bonus = 0, benefit = 0, pension = 0, retireBonus = 0;
    for (const p of r.people) {
      const w = wages.get(p.id)![i];
      salary += w.salary;
      benefit += w.benefit;
      bonus += w.bonus;
      const owner: IncomeOwner = p.id === 'self' ? 'self' : 'spouse';
      const who = { who: owner };
      if (rec) {
        // 時短の期間の給与は別の行にして、カット率がわかるようにする
        const short = w.state === 'short';
        const cut = Math.round((1 - w.ratio) * 100);
        rec.add(i, 'income', short ? `salary:${p.id}:short${cut}` : `salary:${p.id}`, w.state === 'rehire' ? `${p.name}の再雇用の給与` : short ? `${p.name}の給与（時短・${cut}%カット）` : `${p.name}の給与`, w.salary, { sheet: short ? 'work' : 'income', props: short ? undefined : who, work: true, owner });
        rec.add(i, 'income', `benefit:${p.id}`, `${p.name}の育休・時短の給付`, w.benefit, { sheet: 'work', work: true, owner });
        const spread = !!plan[p.id === 'self' ? 'self' : 'spouse']?.bonusSpread;
        rec.add(i, 'income', `bonus:${p.id}`, spread ? `${p.name}の賞与（月々に分けて）` : `${p.name}の賞与`, w.bonus, { sheet: 'income', props: who, work: true, owner });
      }
      if (m === p.retireYM) {
        retireBonus += p.retireBonus;
        rec?.add(i, 'income', `retire:${p.id}`, `${p.name}の退職金`, p.retireBonus, { sheet: 'income', props: { ...who, page: 'retire' }, once: true, owner });
      }
      if (m >= p.pensionYM) {
        const pv = p.pension * Math.pow(1 + pensionGrowth, y - baseYear);
        pension += pv;
        rec?.add(i, 'income', `pension:${p.id}`, `${p.name}の年金`, pv, { sheet: 'income', props: { ...who, page: 'retire' }, owner });
      }
    }
    pre.salary[i] = salary;
    pre.benefit[i] = benefit;
    pre.bonus[i] = bonus;
    pre.pension[i] = Math.round(pension);
    pre.retireBonus[i] = Math.round(retireBonus);
    if (a.childAllowance) {
      pre.allowance[i] = childAllowance(plan.children, m);
      rec?.add(i, 'income', 'allowance', '児童手当', pre.allowance[i], { sheet: 'children' });
    }

    const retiredAll = m >= r.retireAllYM;
    // お小遣いは決まった額なので物価で増やさない（生活費の項目だけ物価に合わせて増やす）
    let living = retiredAll ? r.retireLiving * f : (r.livingTotal - r.pocketTotal) * f + r.pocketTotal;
    if (rec) {
      if (retiredAll) rec.add(i, 'living', 'retire', '老後の生活費', r.retireLiving * f, { sheet: 'assumptions', props: { page: 'life' } });
      else {
        for (const x of plan.living) rec.add(i, 'living', `item:${x.id}`, x.name, x.monthly * f, { sheet: 'living' });
        const pk = plan.pocket;
        if (pk) {
          rec.add(i, 'living', 'pocket:self', `${r.people[0]?.name ?? '本人'}のお小遣い`, pk.self ?? 0, { sheet: 'living', props: { page: 'pocket' } });
          if (plan.spouse) rec.add(i, 'living', 'pocket:spouse', `${r.people[1]?.name ?? '配偶者'}のお小遣い`, pk.spouse ?? 0, { sheet: 'living', props: { page: 'pocket' } });
          // 以前の版の「自由費」（読み込み時にお小遣いへまとめるので、通常は0）
          if (pk.free) rec.add(i, 'living', 'pocket:free', 'お小遣い（共通）', pk.free, { sheet: 'living', props: { page: 'pocket' } });
        }
      }
    }
    let edu = 0;
    let once = 0;
    const kids = childCtxs(r, m, region);
    for (const c of plan.children) {
      const cm = childMonth(c, m, a.childLiving, a.childCostScale ?? 1, kids.get(c.id) ?? null);
      edu += (cm.edu - cm.once) * f;
      once += cm.once * f;
      living += cm.living * f;
      if (rec) {
        for (const k of Object.keys(cm.lv) as ChildLivingPart[])
          rec.add(i, 'living', `child:${c.id}:${k}`, `${c.name}の${CHILD_LIVING_LABEL[k]}`, cm.lv[k] * f, { sheet: 'assumptions', props: { page: 'kids' } });
        for (const k of Object.keys(cm.parts) as EduPart[])
          rec.add(i, 'education', `${c.id}:${k}`, `${c.name} ${EDU_PART_LABEL[k]}`, (cm.parts[k] ?? 0) * f, { sheet: 'childEdit', props: { id: c.id }, once: k === 'entrance' });
      }
    }
    pre.living[i] = Math.round(living);
    pre.educationOnce[i] = Math.round(once);
    pre.education[i] = Math.round(edu) + pre.educationOnce[i];

    let ins = 0, insIn = 0;
    for (const x of r.insurances) {
      if ((x.startYM == null || m >= x.startYM) && (x.endYM == null || m <= x.endYM)) {
        ins += x.monthly;
        rec?.add(i, 'insurance', x.id, x.name, x.monthly, { sheet: 'insEdit', props: { id: x.id } });
      }
      for (const l of x.lumps) {
        if (l.ym !== m) continue;
        insIn += l.amount;
        rec?.add(i, 'income', `ins:${x.id}`, `${x.name}の受取`, l.amount, { sheet: 'insEdit', props: { id: x.id }, once: true });
      }
      const an = x.annuity;
      if (an && m >= an.startYM && m < an.startYM + an.months) {
        insIn += an.monthly;
        rec?.add(i, 'income', `insAn:${x.id}`, `${x.name}の受取（年金形式）`, an.monthly, { sheet: 'insEdit', props: { id: x.id } });
      }
    }
    pre.insurance[i] = Math.round(ins);

    let debt = 0;
    for (const d of plan.debts)
      if (m <= d.endYM) {
        const bp = d.bonus ?? 0;
        if (bp > 0) {
          const v = d.bonusSplit ? (bp * 2) / 12 : mon === 6 || mon === 12 ? bp : 0;
          debt += v;
          rec?.add(i, 'other', `debtBonus:${d.id}`, `${d.name}のボーナス払い${d.bonusSplit ? '（月々に割って）' : ''}`, v, d.std === 'car' ? { sheet: 'living', props: { page: 'car' } } : { sheet: 'debtEdit', props: { id: d.id } });
        }
        debt += d.monthly;
        rec?.add(i, 'other', `debt:${d.id}`, d.name, d.monthly, d.std === 'car' ? { sheet: 'living', props: { page: 'car' } } : { sheet: 'debtEdit', props: { id: d.id } });
      }
    pre.debt[i] = Math.round(debt + evDebt[i]);

    let evOut = 0, evIn = 0;
    for (const e of plan.events) {
      let hit = false;
      if (e.pattern === 'once') hit = m === e.startYM;
      else if (e.pattern === 'monthly') hit = m >= e.startYM && (e.endYM == null || m <= e.endYM);
      else if (e.pattern === 'repeat') {
        const every = Math.max(1, e.everyYears) * 12;
        hit = m >= e.startYM && (m - e.startYM) % every === 0 && (e.endYM == null || m <= e.endYM);
      }
      if (!hit || funded.has(`${e.id}:${m}`)) continue;
      const L = loanPart(e);
      const full = e.inflate ? e.amount * f : e.amount;
      const amt = L ? Math.max(0, full - Math.min(L.amount, full)) : full;
      const meta = { sheet: 'eventEdit', props: { id: e.id }, once: e.pattern !== 'monthly' };
      if (e.kind === 'expense') {
        evOut += amt;
        rec?.add(i, 'other', `ev:${e.id}`, e.name, amt, meta);
      } else {
        evIn += amt;
        rec?.add(i, 'income', `ev:${e.id}`, e.name, amt, meta);
      }
    }
    pre.otherExpense[i] = Math.round(evOut);
    pre.otherIncome[i] = Math.round(evIn + insIn);

    // 先取り貯金（全員が退職するまで）
    const sv = plan.saving;
    if (sv && !retiredAll) {
      const mo = sv.monthly ?? 0;
      const bo = (mon === 6 || mon === 12) && r.people.some((q) => q.bonus > 0 && m < q.retireYM) ? sv.bonus ?? 0 : 0;
      pre.saveIn[i] = Math.round(mo + bo);
      rec?.add(i, 'saving', 'save', '毎月の貯金', mo, { sheet: 'savings' });
      rec?.add(i, 'saving', 'saveBonus', 'ボーナス月の貯金', bo, { sheet: 'savings', once: true });
    }
  }
  if (!rec) byDelta.set(inflationDelta, pre);
  return pre;
}

/**
 * その年の固定資産税・都市計画税（年額）。
 * 1月1日の所有者にかかる。土地は購入の翌月から（売主との清算を含む）、新築の建物は完成の翌年から課税され、
 * 減額の期間もそこから数える。建物の評価は3年ごとの評価替えで下がる
 */
export function propertyTaxForYear(r: Resolved, hm: HouseModel, purchaseYM: YM, y: number): { land: Yen; building: Yen; total: Yen; cut: boolean } {
  if (hm.propertyTaxAnnual != null) return { land: 0, building: 0, total: hm.propertyTaxAnnual, cut: false };
  const py = ymYear(purchaseYM);
  const first = hm.newBuild ? py + 1 : py;
  const cutEnabled = r.plan.housing.newBuildTaxCut;
  const input = { kind: hm.kind, newBuild: hm.newBuild, landPrice: hm.landPrice, buildingPrice: hm.buildingPrice, floorArea: hm.floorArea, landArea: hm.landArea, energy: hm.energy, cutEnabled };
  const parts = propertyTaxParts(input, y - first, cityPlanRateOf(r.plan.assumptions.region), evalAgeAt(y, first));
  const building = y >= first ? parts.building : 0;
  const cut = cutEnabled && hm.newBuild && y >= first && propertyTaxParts({ ...input, cutEnabled: false }, y - first, cityPlanRateOf(r.plan.assumptions.region), evalAgeAt(y, first)).building > parts.building;
  return { land: parts.land, building, total: parts.land + building, cut };
}

/** 住宅ローン控除の1年分（人ごと） */
export interface DeductionYear {
  year: number;
  /** 年末残高（取得対価まで） */
  balance: Yen;
  /** 控除の上限（残高×0.7%） */
  max: Yen;
  /** 実際に引ける額（税額の範囲内） */
  credit: Yen;
  /** うち所得税（年末調整・初年度は確定申告で戻る） */
  incomeTax: Yen;
  /** うち住民税（翌年6月〜翌々年5月の住民税が減る） */
  resident: Yen;
  /** 控除しきれなかった額 */
  unused: Yen;
}

export interface DeductionPlan {
  family: 'kosodate' | 'normal';
  limit: Yen;
  years: number;
  /** 受け取る月 → 金額 */
  incomeTax: Map<YM, Yen>;
  resident: Map<YM, Yen>;
  list: DeductionYear[];
  note: string | null;
}

/** 子育て世帯・若者夫婦世帯か（入居した年の12月31日時点） */
export function isKosodate(r: Resolved, year: number): boolean {
  const dec = toYM(year, 12);
  const young = r.people.length > 1 && r.people.some((p) => ageAt(p.birthYM, dec) < DEDUCTION.youngAge);
  const kid = r.plan.children.some((c) => c.birthYM <= dec && ageAt(c.birthYM, dec) < DEDUCTION.childAge);
  return young || kid;
}

/** その人のその年の額面年収の概算（勤労収入の手取りの割合で、いまの額面年収を伸び縮みさせる。育休の給付は非課税なので除く） */
export function grossInYear(r: Resolved, p: RPerson, year: number): Yen {
  const full = p.net * 12 + p.bonus;
  if (full <= 0 || p.gross <= 0) return 0;
  const ws = wageSeries(r, p);
  let net = 0;
  for (let m = Math.max(r.start, toYM(year, 1)); m <= Math.min(r.end, toYM(year, 12)); m++) {
    const w = ws[m - r.start];
    net += w.salary + w.bonus;
  }
  return Math.round((p.gross * net) / full);
}

/**
 * 住宅ローン控除の計画（年末残高 × 0.7%、人ごとの税額の範囲内）。
 * ローンを組む人が夫婦のときは、額面年収の割合で借入を分ける（ペアローン・連帯債務）。
 * 所得税の分は年末調整で12月（初年度は確定申告で翌年3月）に戻り、引ききれない分は翌年6月から1年間の住民税が減る
 */
export function deductionPlan(r: Resolved, purchase: Purchase, schedule: LoanSchedule): DeductionPlan | null {
  const plan = r.plan;
  const d = plan.housing.deduction;
  if (!d.enabled) return null;
  const hm = purchase.house;
  const py = ymYear(purchase.ym);
  const floor = hm.floorArea;
  let family: 'kosodate' | 'normal' = d.family === 'auto' ? (isKosodate(r, py) ? 'kosodate' : 'normal') : d.family;
  let note: string | null = null;
  if (floor != null && floor < 40) return { family, limit: 0, years: 0, incomeTax: new Map(), resident: new Map(), list: [], note: '床面積40㎡未満は対象外' };
  if (family === 'kosodate' && floor != null && floor < 50) {
    family = 'normal';
    note = '床面積50㎡未満は子育て世帯の上乗せなし';
  }
  const { limit, years } = deductionLimit(hm.energy, family, hm.newBuild, py);
  if (limit <= 0 || years <= 0) return { family, limit, years, incomeTax: new Map(), resident: new Map(), list: [], note: note ?? 'この住宅・入居年は対象外' };
  const borrowers = plan.housing.loan.borrower === 'pair' ? r.people : r.people.filter((p) => p.id === 'self');
  const grossSum = borrowers.reduce((t, p) => t + p.gross, 0);
  const shares = borrowers.map((p) => (borrowers.length === 1 ? 1 : grossSum > 0 ? p.gross / grossSum : 1 / borrowers.length));
  const incomeTax = new Map<YM, Yen>();
  const resident = new Map<YM, Yen>();
  const add = (map: Map<YM, Yen>, ym: YM, v: number) => v > 0 && map.set(ym, (map.get(ym) ?? 0) + v);
  const list: DeductionYear[] = [];
  for (let i = 0; i < years; i++) {
    const year = py + i;
    const k = toYM(year, 12) - purchase.ym; // 12月時点の返済回数
    const raw = k <= 0 ? purchase.loan : k > schedule.months ? 0 : schedule.balance[k - 1];
    const bal = Math.min(raw, hm.price);
    if (bal <= 0) break;
    const row: DeductionYear = { year, balance: bal, max: 0, credit: 0, incomeTax: 0, resident: 0, unused: 0 };
    borrowers.forEach((p, j) => {
      const max = Math.floor(Math.min(bal * shares[j], limit) * DEDUCTION.rate);
      const parts = d.taxCapAnnual != null ? { incomeTax: Math.round(d.taxCapAnnual * shares[j]), residentCap: 0 } : deductibleTaxParts(grossInYear(r, p, year), year);
      const credit = Math.min(max, parts.incomeTax + parts.residentCap);
      const it = Math.min(credit, parts.incomeTax);
      const res = credit - it;
      row.max += max;
      row.credit += credit;
      row.incomeTax += it;
      row.resident += res;
    });
    row.unused = row.max - row.credit;
    list.push(row);
    add(incomeTax, i === 0 ? toYM(year + 1, 3) : toYM(year, 12), row.incomeTax);
    // 住民税は翌年6月〜翌々年5月の12回で減る（端数は6月）
    const per = Math.floor(row.resident / 12);
    for (let q = 0; q < 12; q++) add(resident, toYM(year + 1, 6) + q, q === 0 ? row.resident - per * 11 : per);
  }
  return { family, limit, years, incomeTax, resident, list, note };
}

/**
 * 月次シミュレーション。
 * すべての金額は各月の項目ごとに円単位へ丸めてから足し合わせるため、
 * 月次 → 年次の集計と残高の増減は円単位で一致する。
 */
export function simulate(r: Resolved, purchase: Purchase | null, sc: Scenario, opts?: { detail?: boolean; sale?: boolean }): SimResult {
  const plan = r.plan;
  const sale = opts?.sale && purchase && plan.housing.sale && plan.housing.sale.ym > purchase.ym ? plan.housing.sale : null;
  const rec = opts?.detail ? new Parts(r.end - r.start + 1) : undefined;
  const a = plan.assumptions;
  const rm = Math.pow(1 + sc.returnRate, 1 / 12) - 1;
  const rows: MonthRow[] = [];
  const warnings: SimWarning[] = [];
  const warned = new Set<string>();
  const warn = (code: WarningCode, ym: YM, detail: string) => {
    const key = `${code}:${detail}`;
    if (warned.has(key)) return;
    warned.add(key);
    warnings.push({ code, ym, detail });
  };

  let cash = r.people.reduce((s, p) => s + p.cash, 0);
  let fund = 0;
  let saved = 0;
  const invs: InvState[] = plan.investments.map((x) => {
    const owner = r.people.find((p) => p.id === x.owner) ?? r.people[0];
    return {
      src: x,
      bal: Math.max(0, Math.round(x.balance)),
      basis: Math.max(0, Math.round(x.basis ?? x.balance)),
      unlockYM: x.kind === 'ideco' && owner ? owner.birthYM + 60 * 12 : -Infinity,
    };
  });

  // --- ローン ---
  let schedule: LoanSchedule | null = null;
  const pYM = purchase ? purchase.ym : Infinity;
  if (purchase && purchase.loan > 0) {
    const t = purchase.terms;
    schedule = buildSchedule({
      principal: purchase.loan,
      months: t.years * 12,
      method: t.method,
      ...bonusSpec(t, purchase.ym),
      rateAt: ratePath(t.rateType, t.rate, {
        fixedYears: t.fixedYears,
        afterRate: t.afterRate,
        stressDelta: sc.rateDelta,
        rampMonths: ASSUME.rampMonths,
      }),
      rule125: t.rule125 && t.rateType !== 'fixed',
      prepay: (t.prepayments ?? []).map((x) => ({ k: x.ym - purchase.ym, amount: x.amount, mode: x.mode })),
    });
  }

  const pre = prepare(r, sc.inflationDelta, rec);
  const ded = schedule && purchase ? deductionPlan(r, purchase, schedule) : null;
  const nisaYear = new Map<string, { y: number; ts: number; gr: number }>();
  const idecoYear = new Map<string, number>();
  const hp = plan.housing;
  const reserveMonths = a.reserveMonths;
  const taxByYear: Record<number, number> = {};
  let saleTaxDue: { ym: YM; tax: Yen } | null = null;

  for (let m = r.start; m <= r.end; m++) {
    const i = m - r.start;
    const y = ymYear(m);
    const f = pre.f[i];
    const row: MonthRow = {
      ym: m, salary: 0, bonus: 0, benefit: 0, pension: 0, allowance: 0, otherIncome: 0, retireBonus: 0, deduction: 0, gift: 0,
      living: 0, housing: 0, rent: 0, upkeep: 0, housingOnce: 0, loanPayment: 0, loanBonus: 0, loanInterest: 0, education: 0, educationOnce: 0,
      insurance: 0, debt: 0, otherExpense: 0, contrib: 0, fundIn: 0, fundOut: 0, saveIn: 0, saved: 0, withdraw: 0, autoWithdraw: 0, gain: 0, invTax: 0, cash: 0, invest: 0, fund: 0, loanBalance: 0, need: 0,
    };
    const incF = m >= pYM ? sc.incomeFactor : 1;

    // ---------- 収入・生活費・教育費など（住宅に依存しない部分は事前計算） ----------
    row.salary = Math.round(pre.salary[i] * incF);
    row.benefit = Math.round(pre.benefit[i] * incF);
    row.bonus = Math.round(pre.bonus[i] * incF);
    row.pension = pre.pension[i];
    row.retireBonus = pre.retireBonus[i];
    row.allowance = pre.allowance[i];
    row.living = pre.living[i];
    row.education = pre.education[i];
    row.educationOnce = pre.educationOnce[i];
    row.insurance = pre.insurance[i];
    row.debt = pre.debt[i];
    row.otherExpense = pre.otherExpense[i];
    row.otherIncome = pre.otherIncome[i];
    row.fundIn = pre.fundIn[i];
    row.fundOut = pre.fundOut[i];
    fund += row.fundIn - row.fundOut;
    row.fund = fund;
    row.saveIn = pre.saveIn[i];
    saved += row.saveIn;
    row.saved = saved;
    const retiredAll = m >= r.retireAllYM;

    // ---------- 住まい ----------
    let upkeep = 0;
    const rentEnd = purchase ? purchase.ym + Math.max(0, hp.overlapMonths) : Infinity;
    const sold = !!sale && m > sale.ym;
    if (m < rentEnd) {
      row.rent = r.rent;
      rec?.add(i, 'housing', 'rent', '家賃', r.rent, { sheet: 'housing', props: { page: 'now' } });
    } else if (sold) {
      row.rent = Math.round(sale!.rentAfter * f);
      rec?.add(i, 'housing', 'rentAfter', '売却後の家賃', row.rent, { sheet: 'sale' });
    }
    if (purchase) {
      const hm = purchase.house;
      if (m === purchase.ym) {
        row.housingOnce = Math.round(purchase.down + (hp.movingCost ?? 0));
        row.gift = Math.round(hp.gift);
        if (rec) {
          rec.add(i, 'housing', 'down', '頭金・諸費用（購入時に現金で払う分）', purchase.down, { sheet: 'housing', props: { page: 'plan' }, once: true });
          rec.add(i, 'housing', 'moving', '引越し・家具など', hp.movingCost ?? 0, { sheet: 'housing', props: { page: 'plan' }, once: true });
          rec.add(i, 'income', 'gift', '親などからの援助', hp.gift, { sheet: 'housing', props: { page: 'plan' }, once: true });
        }
      }
      if (m > purchase.ym && !sold) {
        // 固定資産税は1月1日の所有者にかかる。土地は購入の翌月から（売主との清算を含む）、
        // 新築の建物は完成の翌年から課税され、減額の期間もそこから数える。評価は3年ごとの評価替えで下がる
        if (taxByYear[y] === undefined) taxByYear[y] = propertyTaxForYear(r, hm, purchase.ym, y).total;
        const tax = taxByYear[y];
        upkeep = tax / 12 + hm.insuranceAnnual / 12 + hm.maintenanceMonthly * f + hm.parkingMonthly;
        if (rec) {
          const cost = { sheet: 'housing', props: { page: 'cost' } };
          rec.add(i, 'housing', 'tax', '固定資産税・都市計画税', tax / 12, cost);
          rec.add(i, 'housing', 'fire', '火災・地震保険', hm.insuranceAnnual / 12, cost);
          rec.add(i, 'housing', 'maint', hm.kind === 'mansion' ? '管理費・修繕積立金' : '修繕費の積立', hm.maintenanceMonthly * f, cost);
          rec.add(i, 'housing', 'parking', '駐車場', hm.parkingMonthly, cost);
        }
      }
      // 購入後に届く税: 不動産取得税（半年後）、援助の贈与税（翌年3月の申告）
      if (m === purchase.ym + ACQUISITION_TAX.payAfterMonths && hm.acqTax > 0 && !sold) {
        row.housingOnce += hm.acqTax;
        rec?.add(i, 'housing', 'acqTax', '不動産取得税', hm.acqTax, { sheet: 'housing', props: { page: 'cost' }, once: true });
      }
      if (m === toYM(ymYear(purchase.ym) + 1, 3) && hp.gift > 0) {
        const g = giftTax(hp.gift, hp.giftMode ?? 'exempt', hm.energy, ymYear(purchase.ym)).tax;
        if (g > 0) {
          row.housingOnce += g;
          rec?.add(i, 'housing', 'giftTax', '贈与税（親などからの援助）', g, { sheet: 'housing', props: { page: 'tax' }, once: true });
        }
      }
      if (schedule && !sold) {
        const k = m - purchase.ym;
        if (k >= 1 && k <= schedule.months) {
          row.loanPayment = schedule.monthly[k - 1] + schedule.bonus[k - 1];
          row.loanBonus = schedule.bonus[k - 1];
          if (rec) {
            rec.add(i, 'housing', 'loan', '住宅ローンの返済', schedule.monthly[k - 1], { sheet: 'loanTerms' });
            rec.add(i, 'housing', 'loanBonus', '住宅ローンのボーナス返済', schedule.bonus[k - 1], { sheet: 'loanTerms' });
          }
          row.loanInterest = schedule.interest[k - 1];
          row.loanBalance = schedule.balance[k - 1];
          const pp = schedule.prepaid[k - 1];
          if (pp > 0) {
            row.housingOnce += pp;
            rec?.add(i, 'housing', 'prepay', '繰上返済', pp, { sheet: 'loanTerms', props: { page: 'prepay' }, once: true });
          }
        } else if (k < 1) {
          row.loanBalance = k === 0 ? purchase.loan : 0;
        }
      }
      const dIt = sold || !ded ? 0 : ded.incomeTax.get(m) ?? 0;
      const dRes = sold || !ded ? 0 : ded.resident.get(m) ?? 0;
      row.deduction = dIt + dRes;
      if (sale && m === sale.ym) {
        const price = sale.price ?? homeValueAt(hm, (m - purchase.ym) / 12);
        const net = Math.round(price * (1 - SALE_COST_RATE));
        row.otherIncome += net;
        rec?.add(i, 'income', 'sale', '家の売却（売却費用を引いた額）', net, { sheet: 'sale', once: true });
        // 譲渡所得の税（3,000万円の特別控除の後）は翌年3月の確定申告で払う
        const st = saleGainTax({
          price, cost: price - net, landPrice: hm.landPrice, buildingPrice: hm.buildingPrice, misc: hm.misc, kind: hm.kind,
          heldYears: Math.floor((toYM(y, 1) - purchase.ym) / 12), usedYears: (m - purchase.ym) / 12,
        }).tax;
        if (st > 0) saleTaxDue = { ym: toYM(y + 1, 3), tax: st };
        if (row.loanBalance > 0) {
          row.housingOnce += row.loanBalance;
          rec?.add(i, 'housing', 'payoff', '住宅ローンの一括返済', row.loanBalance, { sheet: 'sale', once: true });
          row.loanBalance = 0;
        }
      }
      rec?.add(i, 'income', 'deduction', '住宅ローン控除（所得税の還付）', dIt, { sheet: 'housing', props: { page: 'tax' } });
      rec?.add(i, 'income', 'deductionRes', '住宅ローン控除（住民税が減る分）', dRes, { sheet: 'housing', props: { page: 'tax' } });
      if (saleTaxDue && m === saleTaxDue.ym) {
        row.housingOnce += saleTaxDue.tax;
        rec?.add(i, 'housing', 'saleTax', '家の売却の税（譲渡所得）', saleTaxDue.tax, { sheet: 'sale', once: true });
      }
    }
    row.upkeep = Math.round(upkeep);
    row.housing = row.rent + row.upkeep + row.loanPayment;

    // 予備資金の基準は「毎月かかる支出」。入学費用やボーナス月の返済のような一時的な支出で基準を跳ね上げない
    row.need = row.living + (row.housing - row.loanBonus) + (row.education - row.educationOnce) + row.insurance + row.debt;

    // ---------- 投資（運用益 → 積立 → 計画どおりの取崩し） ----------
    let contrib = 0, withdraw = 0, gain = 0, invTax = 0;
    for (const s of invs) {
      const g = Math.round(s.bal * rm);
      s.bal += g;
      gain += g;
      const x = s.src;
      const active = (x.startYM == null || m >= x.startYM) && (x.endYM == null || m <= x.endYM);
      if (active && x.monthly > 0) {
        let c = x.monthly;
        if (x.kind === 'nisaTsumitate' || x.kind === 'nisaGrowth') {
          const key = x.owner;
          let ny = nisaYear.get(key);
          if (!ny || ny.y !== y) { ny = { y, ts: 0, gr: 0 }; nisaYear.set(key, ny); }
          const used = invs.filter((q) => q.src.owner === x.owner && (q.src.kind === 'nisaTsumitate' || q.src.kind === 'nisaGrowth')).reduce((t, q) => t + q.basis, 0);
          const usedGrowth = invs.filter((q) => q.src.owner === x.owner && q.src.kind === 'nisaGrowth').reduce((t, q) => t + q.basis, 0);
          const annualRoom = x.kind === 'nisaTsumitate' ? 1_200_000 - ny.ts : 2_400_000 - ny.gr;
          const lifeRoom = 18_000_000 - used;
          const growthRoom = x.kind === 'nisaGrowth' ? 12_000_000 - usedGrowth : Infinity;
          const room = Math.max(0, Math.min(annualRoom, lifeRoom, growthRoom));
          if (c > room) {
            warn(lifeRoom < c ? 'nisaLifetime' : 'nisaAnnual', m, x.name);
            c = room;
          }
          if (x.kind === 'nisaTsumitate') ny.ts += c; else ny.gr += c;
        }
        s.bal += c;
        s.basis += c;
        contrib += c;
        rec?.add(i, 'saving', x.id, x.name, c, { sheet: 'invEdit', props: { id: x.id } });
        if (x.kind === 'ideco') idecoYear.set(x.owner, (idecoYear.get(x.owner) ?? 0) + c);
      }
      if (x.withdrawStartYM != null && m >= x.withdrawStartYM && x.withdrawMonthly > 0 && s.bal > 0) {
        if (m < s.unlockYM) {
          warn('idecoLocked', m, x.name);
        } else {
          const w = Math.min(x.withdrawMonthly, s.bal);
          const t = sell(s, w);
          withdraw += w;
          invTax += t;
        }
      }
    }
    row.contrib = contrib;
    row.withdraw = withdraw;
    row.gain = gain;
    // iDeCo の掛金は全額が所得控除。その年の掛金 × 税率の分、12月（年末調整）に税が戻る
    if (ymMonth(m) === 12 && idecoYear.size) {
      for (const [owner, sum] of idecoYear) {
        const who = r.people.find((q) => q.id === owner);
        const refund = who && m < who.retireYM ? Math.floor(sum * marginalTaxRate(who.gross)) : 0;
        if (refund > 0) {
          row.otherIncome += refund;
          rec?.add(i, 'income', `ideco:${owner}`, `${who!.name}のiDeCoの節税（年末調整）`, refund, { sheet: 'invest', once: true, owner: owner === 'spouse' ? 'spouse' : 'self' });
        }
      }
      idecoYear.clear();
    }

    // ---------- 現金 ----------
    const income = incomeOf(row);
    const spend = spendOf(row);
    cash += income - spend - contrib - row.fundIn + withdraw - invTax;

    // ---------- 取崩しルール（設定で明示されている場合のみ） ----------
    const ruleOn = retiredAll ? a.withdrawAfterRetire : a.withdrawBeforeRetire;
    if (ruleOn) {
      const floor = reserveMonths * row.need;
      if (cash < floor) {
        let short = floor - cash;
        const order: Investment['kind'][] = ['taxable', 'nisaGrowth', 'nisaTsumitate', 'ideco'];
        for (const kind of order) {
          for (const s of invs) {
            if (short <= 0) break;
            if (s.src.kind !== kind || s.bal <= 0 || m < s.unlockYM) continue;
            const gainRatio = s.src.kind === 'taxable' ? Math.max(0, (s.bal - s.basis) / s.bal) : 0;
            const gross = Math.min(s.bal, Math.ceil(short / (1 - gainRatio * 0.20315)));
            const t = sell(s, gross);
            row.autoWithdraw += gross;
            invTax += t;
            cash += gross - t;
            short -= gross - t;
          }
        }
      }
    }
    row.invTax = invTax;
    row.cash = Math.round(cash);
    cash = row.cash;
    row.invest = invs.reduce((s, x) => s + x.bal, 0);
    if (row.cash < 0) warn('cashShort', m, '現金残高がマイナス');
    rows.push(row);
  }

  let parts: Part[] | undefined;
  if (rec) {
    parts = rec.list();
    // 購入後の勤労収入には、シナリオの収入倍率を掛ける（行の値と同じ）
    if (purchase && sc.incomeFactor !== 1)
      for (const pt of parts) if (pt.work) for (let i = Math.max(0, purchase.ym - r.start); i < pt.v.length; i++) pt.v[i] *= sc.incomeFactor;
  }
  return {
    start: r.start,
    end: r.end,
    rows,
    schedule,
    purchase,
    warnings,
    pIndex: purchase ? purchase.ym - r.start : -1,
    retireIndex: Math.max(0, r.retireAllYM - r.start),
    parts,
    soldYM: sale ? sale.ym : undefined,
    work: rec ? Object.fromEntries(r.people.map((p) => [p.id === 'self' ? 'self' : 'spouse', wageSeries(r, p)])) : undefined,
  };
}

/** 売却: 課税口座は利益部分に20.315%。取得原価は売却割合に応じて減らす。返り値は税額 */
function sell(s: InvState, amount: number): number {
  if (amount <= 0 || s.bal <= 0) return 0;
  const share = amount / s.bal;
  const basisOut = Math.round(s.basis * share);
  let tax = 0;
  if (s.src.kind === 'taxable') {
    const gainPart = Math.max(0, amount - basisOut);
    tax = Math.floor(gainPart * 0.20315);
  }
  s.bal -= amount;
  s.basis -= basisOut;
  return tax;
}
