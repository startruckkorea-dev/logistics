// KUFRI 리포트(Executive KUFRI)의 계산 — 화면·저장과 무관한 순수 함수.
// 발행본(마감월의 모델별 계산 결과와 상태별 대수)에서 Stock Pipeline 표의 행을 만든다.
//
// 열의 기준이 둘이다.
//   A · B · C · D        : 발행한 순간의 Current Status 로 센 대수
//   YE(연말) IT · OH · Grp : KUFRI 표의 12월 말 값(Invoice · 입항 기준의 흐름 계산)
// 그래서 D 에 입항을 더하고 판매를 빼도 YE OH 와 꼭 맞지는 않는다.
import { STATUS } from "./status.js";
import { computeTotals } from "./kufri.js";

// 상태 → 열. 그 밖의 상태(Ordered(Changeable) · Ordered(Dummy) · Sold 등)는 세지 않는다
const PIPELINE_OF = {
  [STATUS.ORDERED_FIXED]: "a",
  [STATUS.IN_PRODUCTION]: "b",
  [STATUS.SHIPMENT_SCHEDULED]: "b",
  [STATUS.IN_TRANSIT]: "c",
  [STATUS.BONDED_STOCK]: "d",
  [STATUS.OH_STOCK]: "d",
};

/** 상태가 Stock Pipeline 의 어느 열에 들어가는지. 들어가지 않으면 "" */
export const pipelineColumn = (status) => PIPELINE_OF[status] ?? "";

/**
 * 차량의 상태별 대수.
 * @param {Array<{status: string}>} vehicles
 * @returns {{a: number, b: number, c: number, d: number}} a = Fixed, b = Factory, c = In Transit, d = OH(Bonded 포함)
 */
export function pipelineCounts(vehicles) {
  const out = { a: 0, b: 0, c: 0, d: 0 };
  for (const v of vehicles) {
    const column = pipelineColumn(v.status);
    if (column) out[column]++;
  }
  return out;
}

/**
 * 재고월수를 나누는 판매: 그 달까지의 최근 3개월(표 안에서)의 Sales 와 평균.
 * @param {string[]} months 표의 달
 * @param {number[]} sales 월별 Sales(months 와 같은 길이)
 * @param {string} month 기준이 되는 달
 * @returns {{months: string[], values: number[], average: number}} 표에 없는 달이면 빈 목록과 0
 */
export function salesWindow(months, sales, month) {
  const i = months.indexOf(month);
  if (i < 0) return { months: [], values: [], average: 0 };
  const from = Math.max(0, i - 2);
  const values = sales.slice(from, i + 1).map((value) => value || 0);
  return { months: months.slice(from, i + 1), values, average: values.reduce((a, b) => a + b, 0) / values.length };
}

const level = (quantity, average) => (average > 0 ? quantity / average : null);

/**
 * Stock Pipeline 표의 한 행.
 * @param {object} source
 * @param {string[]} source.months 표의 달
 * @param {string} source.month 마감월
 * @param {{a, b, c, d}} source.pipeline 상태별 대수
 * @param {{sales: number[], it: number[], oh: number[]}} source.result 월별 계산 결과
 * @returns {{a, b, c, d, abc, total, itLevel: number|null, ohLevel: number|null, sales: number,
 *   window: {months: string[], values: number[], average: number},
 *   totalLevel: number|null, yeMonth: string, yeIt: number|null, yeOh: number|null, yeGroup: number|null,
 *   yeWindow: object, yeItLevel: number|null, yeOhLevel: number|null, yeGroupLevel: number|null}}
 *   itLevel = C ÷ 평균 Sales, ohLevel = D ÷ 평균 Sales, totalLevel = (A+B+C+D) ÷ 평균 Sales(평균이 0 이면 null).
 *   yeMonth = 마감월이 든 해의 12월. 표에 그 달이 없으면 YE 값은 null.
 *   yeIt · yeOh · yeGroup = 12월 말 수량(Grp = IT + OH), ye…Level = 그 수량 ÷ yeWindow(12월까지 최근 3개월 Sales)의 평균
 */
export function pipelineRow({ months, month, pipeline, result }) {
  const { a, b, c, d } = pipeline;
  const window = salesWindow(months, result.sales, month);
  const yeMonth = `${month.slice(0, 4)}-12`;
  const ye = months.indexOf(yeMonth);
  const at = (list) => (ye < 0 ? null : list[ye] || 0);
  const yeIt = at(result.it);
  const yeOh = at(result.oh);
  const yeGroup = ye < 0 ? null : yeIt + yeOh;
  // 연말의 재고월수는 KUFRI 표의 12월 칸과 같다: 12월 말 수량 ÷ 12월까지 최근 3개월 Sales 평균(계획 값이 섞인다)
  const yeWindow = salesWindow(months, result.sales, yeMonth);
  const yeLevel = (quantity) => (quantity == null ? null : level(quantity, yeWindow.average));
  return {
    a, b, c, d,
    abc: a + b + c,
    total: a + b + c + d,
    itLevel: level(c, window.average),
    ohLevel: level(d, window.average),
    totalLevel: level(a + b + c + d, window.average),
    sales: result.sales[months.indexOf(month)] || 0,
    window,
    yeMonth,
    yeIt,
    yeOh,
    yeGroup,
    yeWindow,
    yeItLevel: yeLevel(yeIt),
    yeOhLevel: yeLevel(yeOh),
    yeGroupLevel: yeLevel(yeGroup),
  };
}

/**
 * Group Stock Flow: 전체 합계의 월말 재고 흐름. 마감월이 든 해의 10 ~ 12월과 다음 해 12개월(표에 있는 달만).
 * @param {object} report 발행본(months · month · groups · limits)
 * @returns {{points: Array<{month: string, actual: boolean, oh: number, it: number, prod: number, sales: number, maxOh: number|null}>,
 *   years: Array<{year: string, prod: number, sales: number, months: number, yeMonth: string, window: object,
 *     it: number|null, oh: number|null, group: number|null, itLevel: number|null, ohLevel: number|null, groupLevel: number|null}>,
 *   maxLevel: number|null}}
 *   points.actual = 마감월까지의 달. maxOh = 그 달까지 최근 3개월 Sales 평균 × maxLevel(다음 해의 달에만, 기준이 없으면 null).
 *   years = 두 해. prod · sales = 그 해의 합계(months = 표에 든 그 해의 달 수), it · oh · group = 12월 말 수량(표에 없으면 null),
 *   …Level = 그 수량 ÷ window(12월까지 최근 3개월 Sales)의 평균. maxLevel = 재고 과잉 상한(개월, 발행본의 limits.overstockLimit)
 */
export function stockFlow(report) {
  const { months, month, groups } = report;
  const total = computeTotals(groups.map((g) => g.result), months.length);
  const first = month.slice(0, 4);
  const second = String(Number(first) + 1);
  const limit = report.limits?.overstockLimit;
  const maxLevel = typeof limit === "number" && limit > 0 ? limit : null;
  const at = (list, i) => list[i] || 0;
  const points = [];
  months.forEach((m, i) => {
    const year = m.slice(0, 4);
    if (!((year === first && m.slice(5) >= "10") || year === second)) return;
    points.push({
      month: m,
      actual: m <= month,
      oh: at(total.oh, i),
      it: at(total.it, i),
      prod: at(total.prod, i),
      sales: at(total.sales, i),
      maxOh: maxLevel != null && year === second ? salesWindow(months, total.sales, m).average * maxLevel : null,
    });
  });
  const years = [first, second].map((year) => {
    let prod = 0;
    let sales = 0;
    let count = 0;
    months.forEach((m, i) => {
      if (m.slice(0, 4) !== year) return;
      prod += at(total.prod, i);
      sales += at(total.sales, i);
      count++;
    });
    const yeMonth = `${year}-12`;
    const ye = months.indexOf(yeMonth);
    const window = salesWindow(months, total.sales, yeMonth);
    const it = ye < 0 ? null : at(total.it, ye);
    const oh = ye < 0 ? null : at(total.oh, ye);
    const group = ye < 0 ? null : it + oh;
    const levelOf = (quantity) => (quantity == null ? null : level(quantity, window.average));
    return { year, prod, sales, months: count, yeMonth, window, it, oh, group, itLevel: levelOf(it), ohLevel: levelOf(oh), groupLevel: levelOf(group) };
  });
  return { points, years, maxLevel };
}

/** 여러 행의 상태별 대수를 더한다 */
export function sumPipelines(list) {
  const out = { a: 0, b: 0, c: 0, d: 0 };
  for (const item of list) for (const key of Object.keys(out)) out[key] += item[key] || 0;
  return out;
}

/**
 * Stock Pipeline 표: 전체 합계 → 차종 합계 → 모델(KUFRI 표와 같은 순서).
 * @param {object} report 발행본
 * @param {string[]} report.months
 * @param {string} report.month 마감월
 * @param {Array<{key, gen, vehicle, label, pipeline: {a, b, c, d}, result: object}>} report.groups KUFRI 표의 순서대로
 * @returns {{total: object, sections: Array<{vehicle: string, row: object, models: Array<{key, gen, label, row: object}>}>}}
 *   row 는 pipelineRow 의 결과. 합계 행의 재고월수는 합계 수량 ÷ 합계 판매 평균이다
 */
export function pipelineTable(report) {
  const { months, month, groups } = report;
  const count = months.length;
  const rowOf = (list) =>
    pipelineRow({ months, month, pipeline: sumPipelines(list.map((g) => g.pipeline)), result: computeTotals(list.map((g) => g.result), count) });
  const vehicles = [...new Set(groups.map((g) => g.vehicle))];
  return {
    total: rowOf(groups),
    sections: vehicles.map((vehicle) => {
      const own = groups.filter((g) => g.vehicle === vehicle);
      return {
        vehicle,
        row: rowOf(own),
        models: own.map((g) => ({ key: g.key, gen: g.gen, label: g.label, row: pipelineRow({ months, month, pipeline: g.pipeline, result: g.result }) })),
      };
    }),
  };
}
