// KUFRI 생산판매계획의 매트릭스 — 묶음마다 제목 줄과 값 줄, 열은 월.
//   모델별 보기: 묶음 = 전체 합계 · 차종 합계 · 모델, 줄 = 행 9종(+ 펼침 행)
//   항목별 보기: 묶음 = 행 9종, 줄 = 전체 합계 · 차종 합계 · 모델(+ 줄마다 펼침 행)
// 두 보기는 놓는 순서만 다르고 내용은 같다.
// 값만 그린다. 계산은 domain/kufri.js, 화면의 조건(연도 · 차종 · 검색 · 보기)은 kufri.js 가 정한다.
import { mk } from "../lib/dom.js";
import { tx } from "../app/i18n.js";
import { stockLevelGrade } from "../domain/kufri.js";
import { salesWindow } from "../domain/kufri-report.js";
import { num } from "../app/charts.js";

// 행 정의. key = 계산 결과의 배열 이름, cls = 행 색(css/kufri.css), flow = 연간 열에 합계를 낸다(아니면 연말 값),
// drill = 칸을 누르면 차량 목록(past = 실적인 달만), subs = 펼침 행(값의 성격 — 실적 · 계획 · 산출 — 이 섞인 행은 모두 둔다).
// 펼침 행 = [배열 이름, 줄 이름, 칸의 차량 목록에 넘기는 구분, 표시]. 구분이 있는 줄은 칸을 눌러 그 줄의 차량을 볼 수 있다.
//   배열 이름을 여러 개 주면 달마다 더해 한 줄로 보여 준다(실적 · 확정). 표시의 hideEmpty = 값이 모두 0 이면 그 줄을 그리지 않는다
export const ROWS = [
  {
    id: "prod", cls: "prod", label: "Production", key: "prod", flow: true, drill: true,
    // Dummy 는 계획 값에 포함된 수량이라 합계에 없다(참고)
    subs: [[["prodActual", "prodFixed"], "실적 · 확정"], ["prodChangeable", "Changeable"], ["prodDummy", "Dummy", "dummy"], ["prodPlan", "계획"]],
  },
  { id: "invoice", cls: "inv", label: "Invoice", key: "invoice", flow: true, drill: true },
  {
    id: "arr", cls: "arr", label: "Arrival", key: "arr", flow: true, drill: true,
    // 도착일 없음 = 미배정이 아닌데 도착 날짜가 없는 차량(입력 누락). 정상이면 없으므로 값이 있을 때만 보인다
    subs: [["arrActual", "실제 도착 정보", "actual"], ["arrCalcAssigned", "산출 · 도착일 없음", "assigned", { hideEmpty: true }], ["arrCalcOpen", "산출 · 미배정", "open"], ["arrCalcCarried", "산출 · 미배정 이월", "carried"], ["arrCalcPlan", "산출 · 계획"]],
  },
  { id: "sales", cls: "sal", label: "Sales", key: "sales", flow: true, drill: "past", subs: [["salesPast", "실적"], ["salesPlanned", "계획"]] },
  { id: "oh", cls: "oh", label: "OH Stock (월말 · 입항일 기준)", key: "oh", subs: [["ohActual", "실적"], ["ohCalc", "산출"]] },
  {
    id: "it", cls: "it", label: "In Transit (월말)", key: "it", drill: true,
    subs: [["itActual", "실적 (Invoice)", "actual"], ["itCalcAssigned", "산출 · 선박 배정", "assigned"], ["itCalcOpen", "산출 · 미배정", "open"], ["itCalcCarried", "산출 · 미배정 이월", "carried"], ["itCalcPlan", "산출 · 계획"]],
  },
  { id: "cover", cls: "cov", label: "재고월수 OH", key: "cover", cover: "oh" },
  { id: "coverIT", cls: "cov", label: "재고월수 In Transit", key: "coverIT", cover: "it" },
  { id: "coverAll", cls: "cov", label: "전체 재고월수", key: "coverAll", cover: "group" },
];

/** 펼침 행이 있는 행의 id */
export const EXPANDABLE = ROWS.filter((row) => row.subs).map((row) => row.id);

// 한 행의 펼침 행 줄들. 펼쳤으면 전부, 아니면 pinned(항상 보여 줄 배열 이름)에 든 줄만
function subLines(row, result, group, open, pinned, extra) {
  if (!row.subs) return [];
  const shown = open[row.id] ? row.subs : row.subs.filter(([key]) => typeof key === "string" && pinned?.has(key));
  return shown.flatMap(([key, label, part, flags]) => {
    const keys = [].concat(key);
    const values = keys.length === 1 ? result[keys[0]] : result[keys[0]].map((_, i) => keys.reduce((total, name) => total + (result[name][i] || 0), 0));
    if (flags?.hideEmpty && !values.some(Boolean)) return [];
    return [{ row, values, sub: keys.join("+"), label, part, group, ...extra }];
  });
}

/**
 * 모델별 보기의 묶음 하나: 한 모델(또는 합계)의 행 9종.
 * @param {{key, title, meta?, result, total?: boolean}} card total = 합계 묶음. key 는 칸의 차량 목록이 묶음을 찾는 데도 쓴다
 * @param {Record<string, boolean>} open 펼친 행
 * @param {Set<string>} [pinned] 펼치지 않아도 모델 묶음에 항상 보여 줄 펼침 행의 배열 이름(편집 중의 계획 줄). 합계 묶음에는 쓰지 않는다
 */
export function modelBody(card, open, pinned) {
  return {
    key: card.key,
    title: card.title,
    meta: card.meta,
    total: Boolean(card.total),
    lines: ROWS.flatMap((row) => [
      { row, values: card.result[row.key], sales: card.result.sales, group: card.key, toggle: Boolean(row.subs) && { id: row.id, on: Boolean(open[row.id]) } },
      ...subLines(row, card.result, card.key, open, card.total ? null : pinned),
    ]),
  };
}

/**
 * 항목별 보기의 묶음 하나: 한 행(Production 등)의 전체 합계 · 차종 합계 · 모델.
 * @param {object} row ROWS 의 행
 * @param {Array<{label: string, result: object, group?: string, strong?: boolean, hint?: string}>} entries hint = 줄 이름에 마우스를 올리면 보이는 설명(모델 줄의 리드타임 등), group = 줄의 key(칸의 차량 목록용. 합계 줄도 준다)
 * @param {Record<string, boolean>} open 펼친 행. 펼치면 줄마다 그 아래에 펼침 행이 나온다
 * @param {Set<string>} [pinned] 펼치지 않아도 모델 줄 아래에 항상 보여 줄 펼침 행의 배열 이름. 합계 줄(strong)에는 쓰지 않는다
 */
export function itemBody(row, entries, open, pinned) {
  return {
    key: `__item|${row.id}`,
    title: tx(row.label),
    cls: row.cls,
    total: true,
    lines: entries.flatMap((entry) => [
      {
        row, values: entry.result[row.key], sales: entry.result.sales, group: entry.group ?? null, label: entry.label, strong: entry.strong, plain: true, hint: entry.hint,
        toggle: Boolean(row.subs) && { id: row.id, on: Boolean(open[row.id]) },
      },
      ...subLines(row, entry.result, entry.group ?? null, open, entry.strong ? null : pinned, { deep: true }),
    ]),
  };
}

/**
 * @param {object} model buildKufri 의 결과
 * @param {object} options
 * @param {string[]} options.months 보여 줄 달(연도 탭으로 고른 두 해)
 * @param {object[]} options.bodies 보여 줄 묶음(modelBody · itemBody 의 결과, 위에서부터)
 * @param {object} options.limits 재고월수 등급의 기준값(stockLevelGrade 의 limits)
 * @param {Set<string>} options.collapsed 접은 묶음의 key
 * @param {null|object} [options.edit] 편집 중일 때만 준다. 계획 값을 넣는 칸을 입력칸으로 그린다:
 *   Production · Sales 모두 모델 줄의 펼침 행 "계획"에 둔다(Production 은 계획 구간, Sales 는 당월부터). 합계 줄에는 입력칸이 없다.
 *   그 줄이 접혀 있어도 보이게 하는 것은 묶음을 만들 때의 pinned 다(modelBody · itemBody).
 *   { sides: {prod, sales}(그 쪽을 입력할 수 있는지), from: {prod, sales}(입력할 수 있는 첫 달), isModel(key)(모델 줄인지),
 *     entered(side, key, month)(넣어 둔 값. 미입력이면 null), pending(side, key, month)(저장 대기인지), init(key)(Sales 의 초기값) }
 * @returns {HTMLElement} 표가 든 상자(.kp-wrap)
 */
export function matrixTable(model, options) {
  const { months, bodies, limits, collapsed, edit } = options;
  const indexOf = Object.fromEntries(model.months.map((month, i) => [month, i]));
  const years = [...new Set(months.map((month) => month.slice(0, 4)))];
  // 열: 달, 그리고 해마다 마지막 달 뒤에 연간 열
  const columns = [];
  for (const year of years) {
    const own = months.filter((month) => month.startsWith(year));
    for (const month of own) columns.push({ month });
    columns.push({ year, months: own });
  }
  const monthClass = (month) =>
    [month === model.current ? "cur" : "", month >= model.planFrom ? "planz" : "", month.endsWith("-01") ? "jan" : ""].filter(Boolean).join(" ");

  const head = mk(
    "thead",
    null,
    mk(
      "tr",
      null,
      mk("th", { class: "lbl", rowspan: 2 }, tx("항목")),
      years.map((year) => mk("th", { class: "yr-h", colspan: columns.filter((c) => c.month?.startsWith(year)).length + 1 }, year))
    ),
    mk(
      "tr",
      null,
      columns.map((column) =>
        column.month
          ? mk(
              "th",
              {
                class: monthClass(column.month),
                title: column.month === model.current ? tx("당월") : column.month === model.planFrom ? tx("Production 계획 구간이 시작하는 달") : null,
              },
              tx("{m}월", { m: Number(column.month.slice(5)) })
            )
          : mk("th", { class: "yr" }, tx("연간 · 연말"))
      )
    )
  );

  // kind = 재고월수의 종류(행의 cover 값). 종류마다 적정 재고월수가 다르다
  const coverNode = (value, kind) =>
    value == null ? mk("span", { class: "faint" }, "—") : mk("span", { class: `kp-cov ${stockLevelGrade(value, kind, limits)}` }, value.toFixed(1));
  const valueNode = (value) => (value ? num(value) : mk("span", { class: "faint" }, "·"));

  // 재고월수 칸의 풍선 도움말: 나누는 판매(그 달까지 최근 3개월의 Sales — 당월부터는 계획 값)와 평균
  const coverTip = (sales, month) => {
    const window = salesWindow(model.months, sales, month);
    const parts = window.months.map((m, i) => `${tx("{m}월", { m: Number(m.slice(5)) })} ${num(window.values[i])} (${m < model.current ? tx("실적") : tx("계획")})`);
    return `Sales ${parts.join(" · ")} · ${tx("평균")} ${window.average.toFixed(1)}`;
  };

  // 값 줄 하나. line.values = 표 전체 달의 배열. line.sales = 재고월수 줄의 풍선 도움말에 쓰는 Sales
  const dataRow = (line) => {
    const { row, values } = line;
    const key = line.sub ?? row.key;
    const cells = columns.map((column) => {
      if (!column.month) {
        const picked = column.months.map((month) => values[indexOf[month]]);
        if (row.cover) return mk("td", { class: "yr" }, coverNode(picked[picked.length - 1], row.cover));
        const value = row.flow ? picked.reduce((a, b) => a + (b || 0), 0) : picked[picked.length - 1];
        return mk("td", { class: `yr${value < 0 ? " neg" : ""}` }, valueNode(value));
      }
      const month = column.month;
      const value = values[indexOf[month]];
      if (row.cover) return mk("td", { class: monthClass(month), title: line.sales ? coverTip(line.sales, month) : null }, coverNode(value, row.cover));
      // 계획 값이 들어가는 칸: Sales 는 당월부터, Production 의 계획 행은 계획 구간
      const planned = (row.id === "sales" && key !== "salesPast" && month >= model.current) || (key === "prodPlan" && month >= model.planFrom);
      // 참고로만 보여 주는 칸: Dummy(계획 값에 포함된 수량)
      const reference = key === "prodDummy";
      const canDrill =
        line.group && value && (line.sub ? Boolean(line.part) : row.drill === true || (row.drill === "past" && month < model.current));
      // 편집 중: 계획 값을 넣는 칸은 입력칸. 빈 칸 = 미입력(Sales 는 초기값이 흐리게 보인다)
      const side = key === "prodPlan" ? "prod" : key === "salesPlanned" ? "sales" : null;
      if (edit && side && edit.sides[side] && month >= edit.from[side] && edit.isModel(line.group)) {
        return mk(
          "td",
          { class: [monthClass(month), "plan", "edit"].filter(Boolean).join(" ") },
          mk("input", {
            class: `kp-in${edit.pending(side, line.group, month) ? " pend" : ""}`,
            type: "text",
            inputmode: "numeric",
            maxlength: 5,
            autocomplete: "off",
            value: edit.entered(side, line.group, month),
            placeholder: side === "sales" ? edit.init(line.group) : null,
            "data-side": side,
            "data-month": month,
            "aria-label": `${row.label} ${month}`,
          })
        );
      }
      return mk(
        "td",
        {
          class: [monthClass(month), planned ? "plan" : "", reference ? "ref" : "", value < 0 ? "neg" : "", canDrill ? "drill" : ""].filter(Boolean).join(" "),
          "data-row": canDrill ? row.id : null,
          "data-month": canDrill ? month : null,
          "data-part": canDrill && line.part ? line.part : null,
          title: reference && value ? tx("참고 — 계획 값에 포함된 수량이라 합계에 더하지 않습니다.") : null,
        },
        valueNode(value)
      );
    });
    let label;
    const caret = line.toggle ? mk("span", { class: "caret" }, line.toggle.on ? "▾" : "▸") : null;
    const toggleAttrs = { "data-tog": line.toggle ? line.toggle.id : null, title: line.toggle ? tx("클릭 → 펼치기 / 접기") : null };
    if (line.sub) label = mk("td", { class: `lbl sub${line.deep ? " deep" : ""}` }, tx(line.label));
    else if (line.plain) {
      // 줄의 설명이 있으면 풍선 도움말에 같이 넣는다
      const title = [line.hint, toggleAttrs.title].filter(Boolean).join("\n") || null;
      label = mk("td", { class: `lbl${line.strong ? " strong" : " sub"}${line.toggle ? " tog" : ""}`, ...toggleAttrs, title }, caret, line.label);
    }
    else {
      label = mk(
        "td",
        { class: `lbl kp-${row.cls}${line.toggle ? " tog" : ""}`, ...toggleAttrs },
        caret,
        tx(row.label)
      );
    }
    const cls = line.sub ? "kp-subrow" : `kp-row kp-r-${row.cls}${line.strong ? " strong" : ""}`;
    return mk("tr", { class: cls, "data-key": line.group }, label, cells);
  };

  const tbodies = bodies.map((body) => {
    const closed = collapsed.has(body.key);
    const title = mk(
      "tr",
      { class: `card-row${body.total ? " total" : ""}`, "data-card": body.key },
      mk(
        "td",
        { class: `lbl${body.cls ? ` kp-${body.cls}` : ""}`, colspan: columns.length + 1 },
        mk("span", { class: "caret" }, closed ? "▸" : "▾"),
        mk("b", null, body.title),
        body.meta ? mk("span", { class: "meta" }, body.meta) : null
      )
    );
    return mk("tbody", null, title, closed ? [] : body.lines.map(dataRow));
  });

  return mk("div", { class: "kp-wrap" }, mk("table", { class: "kp-tbl" }, head, tbodies));
}
