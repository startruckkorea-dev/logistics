// Executive KUFRI — 발행한 KUFRI 를 리포트로 보여 준다(조회 전용).
// 차량 List 는 읽지 않고 발행본 파일(data/kufri-report-store.js)만 읽는다. 그래서 수치는 발행한 뒤에는 바뀌지 않는다.
//   Stock Pipeline : 마감월의 Fixed order ~ OH stock (모델별)
//   Group Stock Flow : 마감 해의 10 ~ 12월과 다음 해의 재고 흐름(전체 합계)
//   Production plan & Invoice status : 준비 중
// 리포트의 제목 · 카드 · 표 머리글은 원래 자료의 영문 표기를 그대로 쓴다(언어를 바꿔도 같다).
import { mk, mkSvg } from "../lib/dom.js";
import { tx } from "../app/i18n.js";
import { num, monthEn } from "../app/charts.js";
import { stockLevelGrade } from "../domain/kufri.js";
import { pipelineTable, stockFlow } from "../domain/kufri-report.js";
import { addMonths } from "../domain/dates.js";
import { listReports, loadReport } from "../data/kufri-report-store.js";

// 화면 상태. 다른 화면에 다녀와도 유지한다. month · revision 이 비어 있으면 가장 최근 것.
// latest = 그 달에서 마지막으로 본 최신 번호. 그 뒤에 새 발행본이 생기면 고른 번호를 버리고 새 것을 보여 준다
const view = { tab: "pipeline", month: "", revision: 0, latest: 0 };

const TABS = [
  ["pipeline", "Stock Pipeline"],
  ["flow", "Group Stock Flow"],
  ["plan", "Production plan & Invoice status"],
];

// "Oct." 처럼 줄인 달 이름
const mon = (month) => `${monthEn(month)}.`;
const fixed1 = (value) => (value == null ? "—" : value.toFixed(1));

function message(root, text, isError) {
  root.replaceChildren(mk("div", { class: "card notice-card" }, mk("p", { class: isError ? "error" : null }, text)));
}

// 재고월수를 나눈 판매: 3개월의 Sales 와 평균
const windowTip = (window) =>
  window?.months.length
    ? `Sales ${window.months.map((month, i) => `${tx("{m}월", { m: Number(month.slice(5)) })} ${num(window.values[i])}`).join(" · ")} · ${tx("평균")} ${window.average.toFixed(1)}`
    : null;

// 상단 카드: A → B → C → D = Total pipeline
function cards(report, total) {
  const m = mon(report.month);
  const next = mon(addMonths(report.month, 1));
  const range = report.fixedProduction;
  const card = (cls, letter, title, value, foot, badge) =>
    mk(
      "div",
      { class: `kr-card kr-${cls}` },
      mk("div", { class: "kr-card-h" }, letter ? mk("b", { class: "letter" }, letter) : null, title),
      mk("div", { class: "kr-card-v" }, mk("span", { class: "value num" }, num(value)), badge ?? null),
      mk("div", { class: "foot" }, foot)
    );
  // 재고월수와 연말 재고월수
  const badge = (level, yeLevel, window, yeWindow) =>
    mk(
      "span",
      { class: "kr-badge" },
      mk("b", { title: windowTip(window) }, `${fixed1(level)} month`),
      mk("span", { title: windowTip(yeWindow) }, `YE ${fixed1(yeLevel)}`)
    );
  const sep = (text) => mk("span", { class: "kr-sep" }, text);
  return mk(
    "div",
    { class: "kr-cards" },
    card("a", "A", `${m} Fixed order`, total.a, range ? `Production ${mon(range.from)} ~ ${mon(range.to)}` : "Ordered(Fixed)"),
    sep("➜"),
    card("b", "B", `${m} Factory stock`, total.b, `Produced before ${next}, not shipped yet`),
    sep("➜"),
    card("c", "C", `${m} In-transit stock`, total.c, "On vessel to Korea", badge(total.itLevel, total.yeItLevel, total.window, total.yeWindow)),
    sep("➜"),
    card("d", "D", `${m} OH stock (TSC)`, total.d, "In Korea (OH + bonded)", badge(total.ohLevel, total.yeOhLevel, total.window, total.yeWindow)),
    sep("="),
    card(
      "total",
      "",
      `Total pipeline of ${m}`,
      total.total,
      "A + B + C + D",
      mk("span", { class: "kr-total-note", title: windowTip(total.window) }, mk("span", null, `${fixed1(total.totalLevel)} months stock`), mk("span", null, `avg. sales ${fixed1(total.window.average)} units`))
    )
  );
}

// 적정 재고월수(기준값)와 요점
function keyPoints(report, total) {
  const year = report.month.slice(0, 4);
  const optimal = report.limits ?? {};
  const criterion = (name, value) =>
    mk("li", null, "Optimal ", mk("b", null, name), " level: ", mk("span", { class: "val" }, typeof value === "number" ? `${value.toFixed(1)} months` : "—"));
  return mk(
    "div",
    { class: "kr-key" },
    mk("h3", null, "Stock level criteria"),
    mk(
      "ul",
      { class: "criteria" },
      criterion("OH stock", optimal.optimalOhLevel),
      criterion("In-transit stock", optimal.optimalItLevel),
      criterion("Group stock", optimal.optimalGroupLevel)
    ),
    mk("h3", null, "Key points"),
    mk(
      "ul",
      null,
      mk("li", null, mk("b", null, `${num(total.total)} units`), " in the pipeline: ", mk("b", { class: "hot" }, fixed1(total.totalLevel))),
      mk("li", null, mk("b", null, `${mon(report.month)} Monthly OH stock`), " level ", mk("b", { class: "hot" }, fixed1(total.ohLevel))),
      mk(
        "li",
        null,
        mk("b", null, `${year} YE Group stock level: `),
        mk("b", { class: "hot" }, fixed1(total.yeGroupLevel)),
        mk("br"),
        "(YE in-transit: ",
        mk("b", { class: "hot" }, fixed1(total.yeItLevel)),
        " + YE OH: ",
        mk("b", { class: "hot" }, fixed1(total.yeOhLevel)),
        ")"
      )
    ),
    freeBox()
  );
}

// Stock Pipeline 탭
function pipelineCard(report) {
  const table = pipelineTable(report);
  const total = table.total;
  const limits = report.limits ?? {};
  // kind = 재고월수의 종류(oh · it · group). 색은 실시간 KUFRI 표와 같은 규칙이다
  const levelNode = (value, kind) =>
    value == null ? mk("span", { class: "faint" }, "—") : mk("span", { class: `kp-cov ${stockLevelGrade(value, kind, limits)}` }, value.toFixed(1));
  const value = (n) => (n ? num(n) : mk("span", { class: "faint" }, n == null ? "—" : "·"));
  // 연말 칸의 풍선 도움말: 12월 말 수량과 나눈 판매
  const yeTip = (row, quantity) => (quantity == null ? null : `${row.yeMonth} ${tx("{n}대", { n: num(quantity) })} ÷ ${windowTip(row.yeWindow) ?? ""}`);
  const cells = (row) => [
    mk("td", { class: "num" }, value(row.a)),
    mk("td", { class: "num" }, value(row.b)),
    mk("td", { class: "num" }, value(row.c)),
    mk("td", { class: "num", title: windowTip(row.window) }, levelNode(row.itLevel, "it")),
    mk("td", { class: "num sum" }, value(row.abc)),
    mk("td", { class: "num" }, value(row.d)),
    mk("td", { class: "num box", title: windowTip(row.window) }, levelNode(row.ohLevel, "oh")),
    mk("td", { class: "num sum" }, value(row.total)),
    mk("td", { class: "num" }, value(row.sales)),
    mk("td", { class: "num", title: yeTip(row, row.yeIt) }, levelNode(row.yeItLevel, "it")),
    mk("td", { class: "num", title: yeTip(row, row.yeOh) }, levelNode(row.yeOhLevel, "oh")),
    mk("td", { class: "num box", title: yeTip(row, row.yeGroup) }, levelNode(row.yeGroupLevel, "group")),
  ];
  const empty = (row) => ![row.a, row.b, row.c, row.d, row.sales, row.yeIt, row.yeOh].some(Boolean);
  const lines = [mk("tr", { class: "grand" }, mk("td", { class: "lbl" }, tx("전체 합계")), cells(total))];
  let hidden = 0;
  for (const section of table.sections) {
    lines.push(mk("tr", { class: "section" }, mk("td", { class: "lbl" }, tx("{v} 합계", { v: section.vehicle || tx("(차종 없음)") })), cells(section.row)));
    for (const model of section.models) {
      if (empty(model.row)) {
        hidden++;
        continue;
      }
      lines.push(mk("tr", null, mk("td", { class: "lbl", title: model.gen || null }, model.label || tx("(모델 없음)")), cells(model.row)));
    }
  }
  const m = mon(report.month);
  const year = report.month.slice(0, 4);
  const band = (cls, top, bottom, more = "") =>
    mk("th", { class: `num${cls ? ` kr-${cls}` : ""}${more}` }, mk("span", null, top), bottom ? mk("span", { class: "sub" }, bottom) : null);
  const head = mk(
    "thead",
    null,
    mk(
      "tr",
      { class: "span" },
      mk("th", { class: "lbl" }),
      mk("th", { colspan: 9 }, `Actual for ${m} closing ${year}`),
      mk("th", { colspan: 3 }, `Year End ${year}`)
    ),
    mk(
      "tr",
      null,
      mk("th", { class: "lbl" }, "Model"),
      band("a", "A", "Fixed"),
      band("b", "B", "Factory"),
      band("c", "C", "In-transit"),
      band("c", "IT level"),
      band("", "A+B+C"),
      band("d", "D", "OH stock"),
      band("d", "OH level", null, " box"),
      band("", "A+B+C+D", "Total"),
      band("", m, "Sales actual"),
      band("c", "YE IT"),
      band("d", "YE OH"),
      band("", "YE Grp", null, " box")
    )
  );
  return mk(
    "div",
    { class: "card" },
    mk(
      "div",
      { class: "card-h" },
      mk("h2", { class: "kr-title" }, `${m} ${year} closing actual: OH stock ${num(total.d)} units with ${m} sales of ${num(total.sales)} units`)
    ),
    cards(report, total),
    mk(
      "div",
      { class: "kr-main" },
      mk("div", { class: "tbl-wrap kr-wrap" }, mk("table", { class: "kr-tbl" }, head, mk("tbody", null, lines))),
      keyPoints(report, total)
    ),
    mk(
      "ul",
      { class: "muted small kr-notes" },
      mk("li", null, tx("A ~ D 는 발행한 순간의 Current Status 로 센 대수입니다. A = Ordered(Fixed), B = In Production · Shipment scheduled, C = In Transit, D = Bonded Stock · OH Stock.")),
      mk("li", null, tx("IT level = C ÷ 최근 3개월 Sales 평균, OH level = D ÷ 최근 3개월 Sales 평균. 칸에 마우스를 올리면 그 3개월의 Sales 와 평균이 나옵니다.")),
      mk("li", null, tx("YE(연말) = KUFRI 표의 12월 말 재고월수(Invoice · 입항 기준의 수량 ÷ 10 ~ 12월 Sales 평균, 계획 값 포함). YE Grp = YE IT + YE OH. A ~ D 와 세는 기준이 달라 D 에서 이어지는 값과 꼭 맞지는 않습니다.")),
      mk("li", null, tx("재고월수의 색: 적정 재고월수(Stock level criteria)에서 허용 폭 안이면 초록, 그보다 벗어나면 노랑, 더 벗어나면 빨강입니다. 실시간 KUFRI 와 같은 기준입니다.")),
      hidden ? mk("li", null, tx("모든 값이 0 인 모델 {n}개는 표에서 뺐습니다(합계에는 들어 있습니다).", { n: num(hidden) })) : null
    )
  );
}

// 사람이 직접 적는 칸(자동 문장 아래). 화면에서는 비워 두고 내보낸 리포트에서 적는다
const freeBox = () => mk("div", { class: "kr-free" }, tx("직접 적는 칸입니다. 내보낸 리포트에서 적습니다."));

// 재고월수 배지(색은 실시간 KUFRI 표와 같은 규칙)
const levelBadge = (value, kind, limits) =>
  value == null ? mk("span", { class: "faint" }, "—") : mk("span", { class: `kp-cov ${stockLevelGrade(value, kind, limits)}` }, value.toFixed(1));

// Group Stock Flow 의 차트 한 장: 해 머리글 · 연 합계 띠 · 꺾은선(OH · In-transit · Max OH) · 달 · Production / Sales / Cash balance 줄
function flowChart(flow, name) {
  const { points, years, maxLevel } = flow;
  const n = points.length;
  const W = 1200;
  const H = 410;
  const labelW = 124;
  const padR = 14;
  const colW = (W - labelW - padR) / n;
  const cx = (i) => labelW + colW * (i + 0.5);
  const plotTop = 96;
  const plotBottom = 296;
  const values = points.flatMap((p) => [p.oh, p.it, p.maxOh ?? 0]);
  const low = Math.min(0, ...values);
  const high = Math.max(1, ...values);
  const step = Math.max(1, Math.ceil((high - low) / 4 / 10) * 10);
  const bottom = Math.floor(low / step) * step;
  const top = Math.ceil(high / step) * step;
  const y = (v) => plotBottom - ((v - bottom) / (top - bottom)) * (plotBottom - plotTop);
  const svg = mkSvg("svg", { class: "kr-flow", viewBox: `0 0 ${W} ${H}`, role: "img" });
  const text = (x, yy, content, cls, anchor = "middle") => mkSvg("text", { x, y: yy, class: cls || null, "text-anchor": anchor }, content);

  // 해 머리글과 연 합계 띠
  const firstCount = points.filter((p) => p.month.slice(0, 4) === years[0].year).length;
  const spans = [
    [years[0], 0, firstCount, "y1"],
    [years[1], firstCount, n, "y2"],
  ].filter(([, from, to]) => to > from);
  for (const [year, from, to, cls] of spans) {
    const x = labelW + colW * from + 2;
    const width = colW * (to - from) - 4;
    const mid = x + width / 2;
    svg.append(
      mkSvg("rect", { class: "yr-box", x, y: 2, width, height: 24 }),
      text(mid, 19, year.year, "yr"),
      mkSvg("rect", { class: `band ${cls}`, x, y: 32, width, height: 32 })
    );
    // 좁은 띠(첫 해의 3개월)에는 두 줄로 적는다
    if (to - from < 6) svg.append(text(mid, 46, `${year.year} Sales FCST (${num(year.sales)} u)`, `band-t ${cls} sm`), text(mid, 59, `& Production (${num(year.prod)} u)`, `band-t ${cls} sm`));
    else svg.append(text(mid, 54, `${year.year} Sales FCST (${num(year.sales)}) & Production (${num(year.prod)})`, `band-t ${cls}`));
  }
  svg.append(mkSvg("rect", { class: "tag", x: 0, y: 32, width: labelW - 6, height: 32 }), text((labelW - 6) / 2, 53, name, "tag-t"));

  // 눈금
  for (let v = bottom; v <= top; v += step) {
    svg.append(mkSvg("line", { class: "grid", x1: labelW, x2: W - padR, y1: y(v), y2: y(v) }), text(labelW - 8, y(v) + 4, num(v), "tick", "end"));
  }
  // 해가 바뀌는 자리
  if (firstCount && firstCount < n) {
    const x = labelW + colW * firstCount;
    svg.append(mkSvg("line", { class: "split", x1: x, x2: x, y1: 30, y2: H - 4 }));
  }

  // 꺾은선과 범례
  const series = [
    { name: "OH stock", cls: "oh", pick: (p) => p.oh },
    { name: "In-transit stock", cls: "it", pick: (p) => p.it },
    ...(maxLevel == null ? [] : [{ name: `Max OH stock (${maxLevel.toFixed(2)} months)`, cls: "max", pick: (p) => p.maxOh }]),
  ];
  let legendX = labelW + 150;
  for (const s of series) {
    const drawn = points.map((p, i) => [i, s.pick(p)]).filter(([, v]) => v != null);
    svg.append(mkSvg("polyline", { class: `ln ${s.cls}`, points: drawn.map(([i, v]) => `${cx(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ") }));
    for (const [i, v] of drawn) {
      const p = points[i];
      const tip = `${monthEn(p.month)} ${p.month.slice(0, 4)} · ${s.name} ${tx("{n}대", { n: num(Math.round(v)) })}`;
      svg.append(mkSvg("circle", { class: `pt ${s.cls}`, cx: cx(i), cy: y(v), r: s.cls === "max" ? 6 : 4, "data-tip": tip }));
    }
    svg.append(mkSvg("line", { class: `ln ${s.cls}`, x1: legendX, x2: legendX + 26, y1: 80, y2: 80 }), text(legendX + 32, 84, s.name, "lg", "start"));
    legendX += 60 + s.name.length * 7;
  }

  // 달과 그 아래의 줄
  const rows = [
    ["Production", 346, (p) => num(p.prod)],
    ["Sales", 368, (p) => num(p.sales)],
    ["Cash balance", 390, () => "–"],
  ];
  svg.append(mkSvg("rect", { class: "stripe", x: 0, y: 353, width: W, height: 21 }));
  points.forEach((p, i) => {
    const january = p.month.endsWith("-01") && i > 0;
    svg.append(text(cx(i), 320, january ? `${monthEn(p.month)} '${p.month.slice(2, 4)}` : monthEn(p.month), "mo"));
    for (const [, yy, pick] of rows) svg.append(text(cx(i), yy, pick(p), p.actual ? "val" : "val fc"));
  });
  for (const [label, yy] of rows) svg.append(text(labelW - 10, yy, label, "row", "end"));
  svg.append(text(labelW - 10, 403, "(in billion KRW)", "row-sub", "end"));
  return svg;
}

// Group Stock Flow 의 오른쪽: 두 해 연말의 재고월수 · 대수와 요점
function flowSide(flow, limits) {
  const { years, points, maxLevel } = flow;
  const cell = (year, quantity, value, kind) =>
    mk(
      "td",
      { class: "num", title: quantity == null ? null : `${year.yeMonth} ${tx("{n}대", { n: num(quantity) })} ÷ ${windowTip(year.window) ?? ""}` },
      levelBadge(value, kind, limits),
      mk("span", { class: "sub" }, quantity == null ? "" : `${num(quantity)} units`)
    );
  const line = (label, key, kind) => mk("tr", null, mk("td", { class: "lbl" }, label), years.map((year) => cell(year, year[key], year[`${key}Level`], kind)));
  const next = years[1];
  const forecast = points.filter((p) => p.maxOh != null);
  const over = forecast.filter((p) => p.oh > p.maxOh).length;
  return mk(
    "div",
    { class: "kr-key" },
    mk(
      "table",
      { class: "kr-ye" },
      mk("thead", null, mk("tr", null, mk("th", { class: "lbl" }, "Stock Level, months"), years.map((year) => mk("th", { class: "num" }, `YE ${year.year}`)))),
      mk("tbody", null, line("In-Transit", "it", "it"), line("OH Total", "oh", "oh"), line("Group Total", "group", "group"))
    ),
    mk("h3", null, "Key points"),
    mk(
      "ul",
      null,
      mk("li", null, mk("b", null, `${next.year} Production `), mk("b", { class: "hot" }, num(next.prod)), " units · ", mk("b", null, "Sales FCST "), mk("b", { class: "hot" }, num(next.sales)), " units"),
      mk(
        "li",
        null,
        mk("b", null, `${next.year} YE Group stock level: `),
        mk("b", { class: "hot" }, fixed1(next.groupLevel)),
        mk("br"),
        "(YE in-transit: ",
        mk("b", { class: "hot" }, fixed1(next.itLevel)),
        " + YE OH: ",
        mk("b", { class: "hot" }, fixed1(next.ohLevel)),
        ")"
      ),
      maxLevel == null || !forecast.length
        ? null
        : mk("li", null, mk("b", null, "OH stock above Max OH stock"), ` (${maxLevel.toFixed(2)} months): `, mk("b", { class: "hot" }, `${over} of ${forecast.length}`), ` months in ${next.year}`)
    ),
    freeBox()
  );
}

// Group Stock Flow 탭. scenarios = [[이름표, 설명, 발행본과 같은 모양의 자료]] — 차트를 하나씩 그린다
function flowCard(report, scenarios) {
  const year = Number(report.month.slice(0, 4));
  const blocks = scenarios.map(([name, about, data]) => {
    const flow = stockFlow(data);
    return mk(
      "div",
      { class: "kr-sc" },
      mk("div", { class: "kr-sc-h" }, mk("b", null, name), mk("span", { class: "muted small" }, about)),
      flow.points.length
        ? mk("div", { class: "kr-main" }, mk("div", { class: "kr-wrap" }, flowChart(flow, name)), flowSide(flow, data.limits ?? {}))
        : mk("p", { class: "muted" }, tx("이 발행본의 표에는 그릴 달이 없습니다."))
    );
  });
  const limit = report.limits?.overstockLimit;
  return mk(
    "div",
    { class: "card" },
    mk("div", { class: "card-h" }, mk("h2", { class: "kr-title" }, `Group Stock Flow ${year} – ${year + 1}`), ),
    blocks,
    mk(
      "ul",
      { class: "muted small kr-notes" },
      mk("li", null, tx("OH stock · In-transit stock 은 KUFRI 표의 월말 값(전체 합계)입니다. {m} 까지는 실적이고 그 뒤는 계획 값을 넣은 산출입니다(파란 기울임 숫자).", { m: report.month })),
      mk(
        "li",
        null,
        typeof limit === "number"
          ? tx("Max OH stock = 그 달까지 최근 3개월 Sales 평균 × 재고 과잉 상한({n}개월, 발행할 때의 기준값).", { n: limit })
          : tx("이 발행본에는 재고 과잉 상한이 없어 Max OH stock 을 그리지 않습니다. 다시 발행하면 나옵니다.")
      ),
      mk("li", null, tx("Stock Level = 12월 말 수량 ÷ 10 ~ 12월 Sales 평균. 색은 Stock Pipeline 과 같은 기준입니다.")),
      mk("li", null, tx("Cash balance 는 시스템에 값이 없어 비워 둡니다."))
    )
  );
}

function pendingCard(title) {
  return mk("div", { class: "card notice-card" }, mk("h2", null, title), mk("p", null, tx("준비 중입니다.")));
}

async function load(root, refresh) {
  message(root, tx("발행한 KUFRI 를 불러오는 중..."));
  let list;
  let report;
  try {
    list = await listReports({ refresh });
    if (!root.isConnected) return;
    if (!list.length) {
      message(root, tx("아직 발행한 KUFRI 가 없습니다. 월말 마감을 하면 여기에 나옵니다."));
      return;
    }
    const picked = list.find((item) => item.month === view.month) ?? list[0];
    view.month = picked.month;
    // 앞의 발행본을 골라 보던 중이라도, 그사이 다시 발행했으면 새 발행본을 보여 준다
    if (!picked.revisions.includes(view.revision) || picked.revisions[0] !== view.latest) view.revision = picked.revisions[0];
    view.latest = picked.revisions[0];
    report = await loadReport(view.month, view.revision);
    if (!root.isConnected) return;
  } catch (err) {
    console.error(err);
    if (root.isConnected) message(root, `${tx("발행한 KUFRI 를 불러오지 못했습니다.")} ${err.status ?? ""}`.trim(), true);
    return;
  }

  const picked = list.find((item) => item.month === view.month);
  const monthSelect = mk("select", null, list.map((item) => mk("option", { value: item.month }, tx("{m} 마감", { m: item.month }))));
  monthSelect.value = view.month;
  monthSelect.addEventListener("change", () => {
    view.month = monthSelect.value;
    view.revision = 0;
    load(root, false);
  });
  const revisionSelect = mk(
    "select",
    { title: tx("다시 발행하면 번호가 올라갑니다. 앞의 발행본도 볼 수 있습니다.") },
    picked.revisions.map((revision, i) => mk("option", { value: revision }, `r${revision}${i === 0 ? ` (${tx("최신")})` : ""}`))
  );
  revisionSelect.value = String(view.revision);
  revisionSelect.addEventListener("change", () => {
    view.revision = Number(revisionSelect.value);
    load(root, false);
  });
  const tabs = mk(
    "div",
    { class: "tabs" },
    TABS.map(([id, label]) => mk("a", { class: `tab${id === view.tab ? " active" : ""}`, href: `#/kufri-report?view=${id}` }, label))
  );
  let body;
  if (!report) body = mk("div", { class: "card notice-card" }, mk("p", { class: "error" }, tx("발행본 파일을 읽을 수 없습니다.")));
  else if (view.tab === "pipeline") body = pipelineCard(report);
  else if (view.tab === "flow") body = flowCard(report, [["Scenario 1", `r${view.revision}`, report]]);
  else body = pendingCard(TABS.find(([id]) => id === view.tab)[1]);

  root.replaceChildren(
    mk(
      "div",
      { class: "kp kr" },
      mk(
        "div",
        { class: "card" },
        mk(
          "div",
          { class: "card-h" },
          mk("h2", null, tx("KUFRI 대시보드")),
          monthSelect,
          revisionSelect,
          report?.publishedAt ? mk("span", { class: "muted small" }, tx("발행한 날 {d}", { d: report.publishedAt })) : null,
          mk("span", { class: "spacer" }),
          mk("button", { class: "btn sm", type: "button", onclick: () => load(root, true) }, tx("새로 고침"))
        ),
        mk("p", { class: "muted small" }, tx("월말 마감 때 발행한 수치입니다. 발행한 뒤의 변경은 다음 발행 때 반영됩니다."))
      ),
      tabs,
      body
    )
  );
}

export const kufriReportPage = {
  render(root, params) {
    // 주소로 탭과 마감월을 정할 수 있다: ?view=flow, ?m=YYYY-MM
    const tab = params.get("view");
    if (TABS.some(([id]) => id === tab)) view.tab = tab;
    const month = params.get("m");
    if (month) {
      view.month = month;
      view.revision = 0;
    }
    const box = mk("div");
    root.append(box);
    load(box, false);
  },
};
