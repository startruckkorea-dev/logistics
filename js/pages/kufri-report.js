// Executive KUFRI — 발행한 KUFRI 를 리포트로 보여 준다(조회 전용).
// 차량 List 는 읽지 않고 발행본 파일(data/kufri-report-store.js)만 읽는다. 그래서 수치는 발행한 뒤에는 바뀌지 않는다.
//   Stock Pipeline : 마감월의 Fixed order ~ OH stock (모델별)
//   Group Stock Flow, Production plan & Invoice status : 준비 중
// 리포트의 제목 · 카드 · 표 머리글은 원래 자료의 영문 표기를 그대로 쓴다(언어를 바꿔도 같다).
import { mk } from "../lib/dom.js";
import { tx } from "../app/i18n.js";
import { num, monthEn } from "../app/charts.js";
import { stockLevelGrade } from "../domain/kufri.js";
import { pipelineTable } from "../domain/kufri-report.js";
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
    )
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
          mk("h2", null, "Executive KUFRI"),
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
