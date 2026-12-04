// KUFRI 생산판매계획 — 차량 데이터와 계획 값에서 월별 생산 · 입항 · 판매 · 재고를 계산해 매트릭스로 보여 준다.
// 계산은 domain/kufri.js, 차량 → 모델 행은 data/kufri-source.js, 표는 kufri-matrix.js. 기준값(마스터·설정)이 있어야 연다.
// 계획 값(Production · Sales)은 "편집"을 눌러 넣고 "편집 종료"에서 저장한다(data/kufri-plan-store.js).
import { mk, cssZoom } from "../lib/dom.js";
import { ENV } from "../lib/config.js";
import { tx } from "../app/i18n.js";
import { openModal, closeModal, toast } from "../app/ui.js";
import { baseDate } from "../app/base-date.js";
import { loadVehicles } from "../data/vehicles.js";
import { loadModelMaster } from "../data/masters.js";
import { loadSettings, checkSettings, settingsFileName } from "../data/settings-store.js";
import { loadPlan, savePlan, planFileName } from "../data/kufri-plan-store.js";
import { PLAN_SIDES, MAX_PLAN, editableFrom, parsePlanValue, applyCells, cellOf, countCells, withoutCells, clipboardGrid, pasteCells } from "../domain/kufri-plan.js";
import { buildKufri, cellVehicles } from "../data/kufri-source.js";
import { stageClass } from "../data/columns.js";
import { num } from "../app/charts.js";
import { matrixTable, modelBody, itemBody, ROWS, EXPANDABLE } from "./kufri-matrix.js";
import { openPublish } from "./kufri-publish.js";
import { readDraft, writeDraft, watchDraft } from "../data/kufri-draft.js";
import { openSave, openHistory } from "./kufri-versions.js";

// 화면 상태. 다른 화면에 다녀와도 유지한다.
//   layout: 보기(model = 모델별, item = 항목별), year: 보여 줄 첫 해(그 해와 다음 해), vehicle: 차종 필터("" = 전체), q: 모델 검색,
//   inactive: 보이는 기간에 생산·판매가 없는 모델도 보인다, open: 펼친 세부 행(두 보기가 같이 쓴다), collapsed: 접은 묶음
const view = { layout: "model", year: "", vehicle: "", q: "", inactive: false, open: {}, collapsed: new Set() };

// 계획 입력의 편집 상태. 화면을 옮겼다 돌아와도 저장 대기를 잃지 않게 화면 밖에 둔다.
//   patch: 쪽(prod · sales) → 모델 행 key → 월 → 값(null = 미입력으로 되돌린다)
//   base: patch 와 같은 칸의, 고치기 시작할 때 저장되어 있던 값(다른 사람과 같은 칸을 고쳤는지 가리는 데 쓴다)
//   history: 되돌리기 기록. 한 번의 입력(붙여넣기는 통째로 한 번) = [{ side, key, month, before }] — before 는 고치기 전에 칸에 있던 값.
//     브라우저 메모리에만 있다. 저장하거나 편집을 끝내면 비운다
const HISTORY_LIMIT = 100;
//   keptAt: 저장 대기를 이 브라우저에 임시로 보관한 시각(보관하지 못했으면 빈 글 — data/kufri-draft.js)
//   resumed: 보관해 둔 초안을 이어서 열었을 때의 안내({ cells, others, savedAt }). 편집을 끝내면 지운다
//   cur: 마지막으로 KUFRI Save 한 버전({ name, kind, signature }). 초안과 같이 보관한다
const edit = { on: false, saving: false, patch: { prod: {}, sales: {} }, base: { prod: {}, sales: {} }, history: [], keptAt: "", resumed: null, cur: null };
const pendingCount = () => PLAN_SIDES.reduce((n, side) => n + countCells(edit.patch[side]), 0);
// 저장 대기가 바뀔 때마다 부른다
const keepDraft = () => {
  edit.keptAt = writeDraft({ patch: edit.patch, base: edit.base, cur: edit.cur });
};
const resetEdit = () => {
  Object.assign(edit, { on: false, patch: { prod: {}, sales: {} }, base: { prod: {}, sales: {} }, history: [], resumed: null });
  keepDraft();
};
// 보관해 둔 초안을 저장 대기로 올린다. 그사이 저장된 값과 같아진 칸은 빼고, 쓸 수 없는 쪽의 칸은 버린다.
// 고치기 전 값(base)은 지금 저장된 값으로 맞춘다 — 그사이 다른 사람이 고친 칸은 others 로 세어 알린다
function adoptDraft(draft, plan, usable) {
  const patch = { prod: {}, sales: {} };
  const base = { prod: {}, sales: {} };
  let cells = 0;
  let others = 0;
  for (const side of PLAN_SIDES) {
    if (!usable(side)) continue;
    for (const [key, row] of Object.entries(draft.patch[side])) {
      for (const [month, value] of Object.entries(row)) {
        const saved = cellOf(plan[side].cells, key, month);
        if (value === saved) continue;
        (patch[side][key] ??= {})[month] = value;
        (base[side][key] ??= {})[month] = saved;
        cells++;
        if (saved !== (draft.base[side][key]?.[month] ?? null)) others++;
      }
    }
  }
  Object.assign(edit, { patch, base, history: [], cur: draft.cur, on: cells > 0 || edit.on, resumed: cells ? { cells, others, savedAt: draft.savedAt } : null });
  edit.keptAt = cells ? draft.savedAt : "";
}
// 다른 탭이 초안을 바꿨을 때 지금 열린 KUFRI 화면이 할 일
let onDraftChanged = null;
watchDraft(() => onDraftChanged?.());
const SIDE_LABEL = { prod: "Production", sales: "Sales" };

const TOTAL_KEY = "__total";
const sectionKey = (vehicle) => `__vehicle|${vehicle}`;
const commLink = (list) => `#/logistics?comm=${list.map((v) => encodeURIComponent(v.commission_no)).join(",")}`;

const NOTE_LABEL = {
  prod: { actual: "실적", fixed: "확정", changeable: "Changeable", dummy: "Dummy" },
  arr: { actual: "실제 도착 정보", assigned: "산출 · 도착일 없음", open: "산출 · 미배정", carried: "산출 · 미배정 이월" },
  it: { actual: "실적 (Invoice)", assigned: "산출 · 선박 배정", open: "산출 · 미배정", carried: "산출 · 미배정 이월" },
};
// 차량 목록의 구분에 쓰는, 실제 도착 정보가 온 열
const SOURCE_LABEL = { ata: "실제 도착 정보 · ATA", eta: "실제 도착 정보 · ETA From EUKOR/PIRT", planned: "실제 도착 정보 · Planned Arrival" };
// 모델 행의 리드타임(계획 수량에 쓰는 값)과 그 값이 온 연식
const leadText = (group) => tx("리드타임 {n}개월", { n: group.lead }) + (group.leadYear ? ` (MY ${group.leadYear})` : "");

// 칸의 차량 목록 창. groups = 그 줄에 든 모델 행(모델 줄은 하나, 합계 줄은 여러 개 — 그때는 Model 열을 보여 준다)
function openCell(model, title, groups, rowId, month, part) {
  const items = groups.flatMap((group) =>
    cellVehicles(group, rowId, month, model.planFrom, model.current, part).map((item) => ({ ...item, model: group.label }))
  );
  const many = groups.length > 1;
  const row = ROWS.find((r) => r.id === rowId);
  const vehicles = items.map((item) => item.v);
  const copy = mk("button", { class: "btn", type: "button" }, tx("Commission No 복사"));
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(vehicles.map((v) => v.commission_no).join("\n"));
      toast(tx("복사했습니다"), tx("{n}건", { n: num(vehicles.length) }));
    } catch (err) {
      console.error(err);
      toast(tx("복사하지 못했습니다"), "");
    }
  });
  openModal(
    `${title} · ${row.label.split(" (")[0]}${part ? ` · ${tx(NOTE_LABEL[rowId][part])}` : ""} · ${month}`,
    [
      // 모델 하나의 목록이면 그 모델 행의 리드타임과 연식도 보여 준다
      mk("p", { class: "muted small" }, [tx("{n}대", { n: num(items.length) }), many ? "" : leadText(groups[0])].filter(Boolean).join(" · ")),
      mk(
        "table",
        { class: "tbl compact" },
        mk(
          "thead",
          null,
          mk("tr", null, many ? mk("th", null, "Model") : null, mk("th", null, "Commission No"), mk("th", null, "Current Status"), mk("th", null, "MY"), mk("th", null, tx("리드타임(월)")), mk("th", null, "PM"), mk("th", null, tx("입항월")), mk("th", null, tx("구분")))
        ),
        mk(
          "tbody",
          null,
          items.map((item) =>
            mk(
              "tr",
              null,
              many ? mk("td", null, item.model) : null,
              mk("td", { class: "mono" }, item.v.commission_no),
              mk("td", null, mk("span", { class: `pill ${stageClass(item.v.current_status)}` }, item.v.current_status)),
              mk("td", null, item.v.model_year ?? ""),
              mk("td", { class: "num" }, item.lead),
              mk("td", { class: "mono" }, item.pm),
              mk("td", { class: "mono" }, item.arrival),
              mk("td", null, item.note ? tx(SOURCE_LABEL[item.source] ?? NOTE_LABEL[rowId]?.[item.note] ?? item.note) : "")
            )
          )
        )
      ),
    ],
    [
      copy,
      mk("a", { class: "btn primary", href: commLink(vehicles), onclick: closeModal }, tx("Logistics 에서 보기")),
      mk("button", { class: "btn", type: "button", onclick: closeModal }, tx("닫기")),
    ]
  );
}

// Rejected 구역: 계산에 넣지 않는 차량을 모델 × PM 월로 보여 준다
function rejectedCard(model) {
  const months = [...new Set(model.rejected.flatMap((group) => Object.keys(group.byMonth)))].sort();
  const hasNoPm = model.rejected.some((group) => group.noPm.length);
  const total = model.rejected.reduce((n, group) => n + group.count, 0);
  const cell = (list) => (list?.length ? mk("td", { class: "num lnk", "data-href": commLink(list) }, num(list.length)) : mk("td", { class: "num muted" }, "·"));
  return mk(
    "div",
    { class: "card" },
    mk(
      "div",
      { class: "card-h" },
      mk("h2", null, "Rejected"),
      mk("span", { class: "desc" }, tx("위 표의 계산에 넣지 않는 차량 · 모델 × PM 월 · {n}대 · 칸 클릭 → Logistics 목록", { n: num(total) }))
    ),
    total
      ? mk(
          "div",
          { class: "tbl-wrap" },
          mk(
            "table",
            { class: "tbl compact" },
            mk(
              "thead",
              null,
              mk(
                "tr",
                null,
                mk("th", null, "Vehicle"),
                mk("th", null, "Model"),
                months.map((month) => mk("th", { class: "num" }, month)),
                hasNoPm ? mk("th", { class: "num" }, tx("PM 없음")) : null,
                mk("th", { class: "num" }, tx("합계"))
              )
            ),
            mk(
              "tbody",
              null,
              model.rejected.map((group) =>
                mk(
                  "tr",
                  null,
                  mk("td", null, group.vehicle),
                  mk("td", null, group.label),
                  months.map((month) => cell(group.byMonth[month])),
                  hasNoPm ? cell(group.noPm) : null,
                  cell([...Object.values(group.byMonth).flat(), ...group.noPm])
                )
              )
            )
          )
        )
      : mk("p", { class: "muted" }, tx("Rejected 차량이 없습니다."))
  );
}

function legend() {
  const chip = (row) => mk("span", { class: `kp-chip kp-${row.cls}` }, row.label.split(" (")[0]);
  const shown = ROWS.filter((row) => !row.cover);
  return mk(
    "div",
    { class: "kp-legend" },
    mk("div", null, shown.map(chip), mk("span", { class: "kp-chip kp-cov" }, tx("재고월수"))),
    mk(
      "ul",
      null,
      mk("li", null, tx("Production 은 PM 월 기준입니다. 실적 = In Production 이후 상태, 확정 = Ordered(Fixed), Changeable = Ordered(Changeable), Dummy = Ordered(Dummy). Cancelled · Rejected 와 PM 이 없는 차량은 세지 않습니다.")),
      mk("li", null, tx("Production 합계 = 실적 + 확정 + Changeable + 계획(계획 값은 다다음 달부터). Dummy 는 계획 값에 포함된 수량이라 합계 · Arrival · In Transit 에 더하지 않고 참고로만 보여 줍니다.")),
      mk("li", null, tx("Arrival 과 OH Stock 은 입항(ATA) 기준입니다. TSC 입고일이나 Current Status 의 OH Stock(통관 후)과 다릅니다. 입항월 = ATA → ETA 선사 → Pl. arrival(실제 도착 정보), 없으면 PM + 리드타임(산출).")),
      mk("li", null, tx("산출의 구분: 미배정 = Vessel 이 없는 선적 전 차량, 미배정 이월 = 미배정 중 PM + 리드타임이 당월보다 앞인 차량(선적·입항의 미배정 이월과 같은 기준), 계획 = 계획 수량. In Transit 의 선박 배정 = 미배정이 아닌데 Invoice 가 없는 차량. Arrival 의 도착일 없음 = 미배정이 아닌데 도착 날짜가 없는 차량(있을 때만 보입니다).")),
      mk("li", null, tx("미배정 이월 차량은 당월과 다음 달에는 운송 중, 그 다음 달에 입항하는 것으로 봅니다.")),
      mk("li", null, tx("In Transit(월말): Invoice 가 있는 차량은 Invoice 월부터(실적), 없는 차량과 계획 수량은 생산월 다음 달부터(산출) 입항 전 달까지. Invoice 가 없는 차량은 기준값이 정한 달까지 Shipping 월을 Invoice 월로 봅니다.")),
      mk("li", null, tx("Sales: 전달까지 실적, 당월부터 계획(값이 없으면 기준값의 초기값). OH Stock = 전월 OH + Arrival − Sales. 재고월수 = 재고 ÷ 최근 3개월 평균 Sales.")),
      mk("li", null, tx("지난 달에는 실적만 남깁니다. Invoice 가 없는 차량의 In Transit 과, 아직 들어오지 않은 차량의 추정 입항월이 지난 달이면 당월로 넘깁니다.")),
      mk("li", null, tx("OH Stock 의 실적 = 지난 달 말에 실제 도착 정보가 있고 판매되지 않은 차량. 지난 달의 산출에 값이 남으면 입항 정보가 없는 차량이 있다는 뜻입니다. 당월부터는 전부 산출입니다."))
    )
  );
}

function build(root, data) {
  // 그 쪽의 계획 파일을 쓸 수 있는지(모양이 다르거나 환경이 다른 파일은 읽지도 쓰지도 않는다)
  const usable = (side) => !data.plan[side].invalid && !data.plan[side].wrongEnv;
  // 저장 대기가 없으면 이 브라우저에 보관해 둔 초안을 이어서 연다
  if (!pendingCount()) {
    const draft = readDraft();
    if (draft) adoptDraft(draft, data.plan, usable);
  }
  // 저장된 계획 값에 저장 대기 중인 입력을 얹어 계산한다. 입력할 때마다 다시 부른다
  let model;
  const compute = () => {
    model = buildKufri({
      vehicles: data.vehicles,
      models: data.models,
      settings: data.settings,
      today: baseDate(),
      plan: { prod: applyCells(data.plan.prod.cells, edit.patch.prod), sales: applyCells(data.plan.sales.cells, edit.patch.sales) },
    });
  };
  compute();
  const years = [...new Set(model.months.map((month) => month.slice(0, 4)))];
  if (!years.includes(view.year)) view.year = years.includes(model.current.slice(0, 4)) ? model.current.slice(0, 4) : years[0];
  const vehicles = model.sections.map((section) => section.vehicle);
  if (!vehicles.includes(view.vehicle)) view.vehicle = "";
  const box = mk("div", { class: "kp" });
  let showLegend = false;
  // 지금 그려진 표의 묶음과 모델 수(표를 그릴 때마다 바뀐다)
  let bodies = [];
  let counts = { shown: 0, hidden: 0 };
  let bar = mk("span");
  let undoButton = null;
  const setBar = () => {
    const pending = pendingCount();
    bar.textContent = edit.on ? tx("저장 대기 {n}건 → '편집 종료' 시 저장", { n: num(pending) }) : "";
    // 저장 대기는 이 브라우저에만 임시로 있다(모두가 보는 계획 값에는 아직 없다)
    if (edit.on && pending) bar.textContent += edit.keptAt ? ` · ${tx("이 PC 에 임시 보관 {t}", { t: new Date(edit.keptAt).toLocaleTimeString() })}` : ` · ${tx("임시 보관 안 됨")}`;
    if (undoButton) undoButton.disabled = edit.saving || !edit.history.length;
  };
  // 칸에 지금 들어 있는 값: 저장 대기 중이면 그 값, 아니면 저장된 값. 미입력이면 null
  const enteredOf = (side, key, month) => {
    const row = edit.patch[side][key];
    return row && month in row ? row[month] : cellOf(data.plan[side].cells, key, month);
  };

  // KUFRI Save · History 에 넘기는 것(kufri-versions.js)
  const versionContext = {
    model: () => model,
    plan: () => ({ prod: applyCells(data.plan.prod.cells, edit.patch.prod), sales: applyCells(data.plan.sales.cells, edit.patch.sales) }),
    settings: data.settings,
    pending: pendingCount,
    cur: () => edit.cur,
    setCur: (next) => {
      edit.cur = next;
      keepDraft();
    },
  };
  // 다른 탭에서 초안이 바뀌면 그 내용으로 맞춘다(두 탭이 서로의 입력을 덮어쓰지 않게)
  onDraftChanged = () => {
    if (!root.isConnected || edit.saving) return;
    const draft = readDraft();
    if (draft) adoptDraft(draft, data.plan, usable);
    else Object.assign(edit, { patch: { prod: {}, sales: {} }, base: { prod: {}, sales: {} }, history: [], keptAt: "", resumed: null, cur: null });
    edit.resumed = null;
    compute();
    draw();
    toast(tx("다른 탭에서 계획 입력이 바뀌었습니다"), tx("이 탭을 그 내용으로 맞췄습니다."));
  };

  // 편집 중인 표에 넘기는 것(kufri-matrix.js 의 options.edit)
  const editOptions = () => {
    const init = new Map(model.groups.map((group) => [group.key, group.result.salesInit]));
    return {
      sides: { prod: usable("prod"), sales: usable("sales") },
      from: { prod: editableFrom("prod", model.current), sales: editableFrom("sales", model.current) },
      isModel: (key) => init.has(key),
      entered: enteredOf,
      pending: (side, key, month) => month in (edit.patch[side][key] ?? {}),
      init: (key) => init.get(key),
    };
  };

  // 표: 화면의 조건(연도 · 차종 · 검색 · 보기)과 지금의 계산 결과로 묶음을 만들어 그린다
  const buildTable = () => {
    const nextYear = String(Number(view.year) + 1);
    const months = model.months.filter((month) => month.startsWith(view.year) || month.startsWith(nextYear));
    const term = view.q.trim().toLowerCase();
    // 보이는 기간(고른 두 해)에 Production 과 Sales 가 모두 0 인 모델은 숨긴다. 합계에는 숨긴 모델도 들어 있다
    const shownIndexes = months.map((month) => model.months.indexOf(month));
    const live = (group) => group.active && shownIndexes.some((i) => group.result.prod[i] || group.result.sales[i]);
    const found = (group) => !term || `${group.label} ${group.gen}`.toLowerCase().includes(term);
    const match = (group) => (view.inactive || live(group)) && found(group);
    let hiddenModels = 0;
    const cards = [{ key: TOTAL_KEY, title: tx("전체 합계"), meta: tx("모델 {n}개", { n: num(model.groups.length) }), result: model.total, total: true }];
    let shownModels = 0;
    for (const section of model.sections) {
      if (view.vehicle && section.vehicle !== view.vehicle) continue;
      const own = section.groups.filter(match);
      hiddenModels += section.groups.filter((group) => found(group) && !live(group)).length;
      cards.push({
        key: sectionKey(section.vehicle),
        title: tx("{v} 합계", { v: section.vehicle || tx("(차종 없음)") }),
        meta: tx("모델 {n}개", { n: num(section.groups.length) }),
        result: section.total,
        total: true,
      });
      for (const group of own) {
        shownModels++;
        cards.push({
          key: group.key,
          title: group.label || tx("(모델 없음)"),
          meta: [group.gen, leadText(group), tx("차량 {n}대", { n: num(group.inputs.length) })]
            .filter(Boolean)
            .join(" · "),
          result: group.result,
        });
      }
    }

    // 편집 중에는 입력칸이 있는 "계획" 줄을, 그 행을 펼치지 않아도 모델마다 보여 준다
    const pinned = new Set(edit.on ? [usable("prod") ? "prodPlan" : "", usable("sales") ? "salesPlanned" : ""].filter(Boolean) : []);
    // 묶음: 모델별 보기는 합계 · 모델마다, 항목별 보기는 행(Production 등)마다
    bodies =
      view.layout === "item"
        ? ROWS.map((row) =>
            itemBody(
              row,
              cards.map((card) => ({ label: card.title, result: card.result, group: card.key, strong: Boolean(card.total), hint: card.total ? null : card.meta })),
              view.open,
              pinned
            )
          )
        : cards.map((card) => modelBody(card, view.open, pinned));
    counts = { shown: shownModels, hidden: hiddenModels };
    return matrixTable(model, { months, bodies, limits: data.settings, collapsed: view.collapsed, edit: edit.on ? editOptions() : null });
  };

  // 입력한 값만 반영해 표를 다시 그린다(머리의 버튼은 그대로 둔다 — 입력칸을 벗어나며 누른 버튼이 사라지지 않게).
  // 입력칸에 있던 커서는 같은 칸으로 돌려놓는다
  const redrawTable = () => {
    const before = box.querySelector(".kp-wrap");
    if (!before) return;
    const active = document.activeElement;
    const focused = active?.matches?.("input.kp-in") && before.contains(active) ? { key: active.closest("tr").dataset.key, side: active.dataset.side, month: active.dataset.month } : null;
    const keep = { top: before.scrollTop, left: before.scrollLeft };
    const next = buildTable();
    before.replaceWith(next);
    next.scrollTop = keep.top;
    next.scrollLeft = keep.left;
    setBar();
    if (!focused) return;
    const again = [...next.querySelectorAll("input.kp-in")].find(
      (input) => input.dataset.side === focused.side && input.dataset.month === focused.month && input.closest("tr").dataset.key === focused.key
    );
    if (again) {
      again.focus();
      again.select();
    }
  };

  // 다시 그려도 표와 화면의 스크롤 위치를 그대로 둔다. toTop = 보기 · 연도 · 차종을 바꿔 표의 내용이 달라질 때는 표를 맨 위로
  const draw = (toTop) => {
    const before = box.querySelector(".kp-wrap");
    const keep = { top: toTop ? 0 : before?.scrollTop ?? 0, left: before?.scrollLeft ?? 0, x: window.scrollX, y: window.scrollY };
    const table = buildTable();
    const setCollapsed = (on) => {
      const anchor = firstVisible();
      for (const body of bodies) {
        if (on) view.collapsed.add(body.key);
        else view.collapsed.delete(body.key);
      }
      drawKeeping(anchor);
    };
    const setOpen = (on) => {
      const anchor = firstVisible();
      for (const id of EXPANDABLE) view.open[id] = on;
      drawKeeping(anchor);
    };
    // 항목별 보기의 바로 가기: 그 행의 묶음이 표의 맨 위에 오게 한다
    const jump = (key) => {
      if (view.collapsed.has(key)) {
        view.collapsed.delete(key);
        draw();
      }
      const wrap = box.querySelector(".kp-wrap");
      const target = [...wrap.querySelectorAll("tr.card-row")].find((tr) => tr.dataset.card === key);
      if (target) wrap.scrollTop = target.offsetTop - wrap.querySelector("thead").offsetHeight;
    };

    const tab = (label, active, onclick) => mk("button", { class: `kp-tab${active ? " on" : ""}`, type: "button", onclick }, label);
    const pair = (label, onOpen, onClose) =>
      mk("span", { class: "kp-pair" }, mk("span", { class: "muted small" }, label), mk("span", { class: "kp-tabs" }, tab(tx("모두 펼치기"), false, onOpen), tab(tx("모두 접기"), false, onClose)));
    const search = mk("input", { class: "st-search", placeholder: tx("모델 검색"), value: view.q });
    search.addEventListener("input", () => {
      view.q = search.value;
      draw();
      // 다시 그린 뒤에도 이어서 입력할 수 있게 한다
      const again = box.querySelector(".st-search");
      again.focus();
      again.setSelectionRange(again.value.length, again.value.length);
    });
    const inactive = mk("input", { type: "checkbox" });
    inactive.checked = view.inactive;
    inactive.addEventListener("change", () => {
      view.inactive = inactive.checked;
      draw();
    });
    const loaded = data.loadedAt instanceof Date ? data.loadedAt.toLocaleTimeString() : "";
    bar = mk("span", { class: "muted small" });
    undoButton = edit.on ? mk("button", { class: "btn sm", type: "button", title: "Ctrl+Z", onclick: () => undo() }, tx("되돌리기")) : null;
    setBar();
    const canEdit = usable("prod") || usable("sales");
    const editButton = mk(
      "button",
      {
        class: `btn sm${edit.on ? " primary" : ""}`,
        type: "button",
        disabled: edit.saving || !canEdit,
        title: canEdit ? tx("Production · Sales 계획 값을 입력합니다.") : tx("계획 파일을 쓸 수 없어 입력할 수 없습니다."),
        onclick: () => (edit.on ? finish() : startEdit()),
      },
      // 편집을 시작할 때는 계획 값을 다시 읽느라 잠깐 기다린다
      edit.saving ? (edit.on ? tx("저장 중...") : tx("불러오는 중...")) : edit.on ? tx("편집 종료") : tx("편집")
    );
    // 저장된 계획 값이 언제 · 누구의 것인지
    const savedText = (side) => {
      const state = data.plan[side];
      if (state.missing) return tx("저장된 값 없음");
      const at = state.modifiedAt ? new Date(state.modifiedAt).toLocaleString() : "";
      return [at, state.modifiedBy].filter(Boolean).join(" · ") || tx("저장됨");
    };

    box.replaceChildren(
      mk(
        "div",
        { class: "card" },
        mk(
          "div",
          { class: "card-h" },
          mk("h2", null, tx("KUFRI 생산판매계획")),
          mk("span", { class: "desc" }, tx("당월 {m} · 차량 데이터와 계획 값으로 계산한 값입니다", { m: model.current })),
          mk("span", { class: "spacer" }),
          bar,
          editButton,
          undoButton,
          edit.on ? mk("button", { class: "btn sm", type: "button", disabled: edit.saving, onclick: cancel }, tx("변경 취소")) : null,
          mk("button", { class: "btn sm", type: "button", disabled: edit.saving, title: tx("지금 화면의 계획을 이름을 붙여 버전으로 남깁니다. 모두가 보는 계획 값은 바뀌지 않습니다."), onclick: () => openSave(versionContext) }, "KUFRI Save"),
          mk("button", { class: "btn sm", type: "button", disabled: edit.saving, title: tx("저장된 버전 목록"), onclick: () => openHistory(versionContext) }, "History"),
          mk("span", { class: "muted small" }, loaded ? tx("List 를 읽은 시각 {t}", { t: loaded }) : ""),
          mk("button", { class: "btn sm", type: "button", disabled: edit.on, onclick: () => load(root, true) }, tx("새로 고침")),
          mk(
            "button",
            {
              class: "btn sm",
              type: "button",
              disabled: edit.on,
              title: tx("마감월의 수치를 KUFRI 대시보드에 발행합니다. 월말 마감을 하면 같이 발행됩니다."),
              onclick: () => openPublish(data.vehicles),
            },
            tx("발행")
          ),
          mk(
            "button",
            {
              class: `btn sm${showLegend ? " primary" : ""}`,
              type: "button",
              onclick: () => {
                showLegend = !showLegend;
                draw();
              },
            },
            tx("범례 · 계산 규칙")
          )
        ),
        showLegend ? legend() : null,
        mk(
          "p",
          { class: "muted small kp-plan-info" },
          `${tx("계획 값")} — ${PLAN_SIDES.map((side) => `${SIDE_LABEL[side]}: ${savedText(side)}`).join(" / ")}`
        ),
        PLAN_SIDES.filter((side) => !usable(side)).map((side) =>
          mk("p", { class: "error small" }, tx("{s} 계획 파일({f})의 형식이나 환경이 맞지 않아 읽지 않았습니다. 그 계획은 입력할 수 없습니다.", { s: SIDE_LABEL[side], f: planFileName(side) }))
        ),
        edit.on && edit.resumed
          ? mk(
              "div",
              { class: "callout warn" },
              tx("이 PC 에 임시로 보관해 둔 계획 입력 {n}칸({t})을 이어서 엽니다. 아직 저장되지 않았습니다 — '편집 종료'에서 저장하거나 '변경 취소'로 버립니다.", {
                n: num(edit.resumed.cells),
                t: edit.resumed.savedAt ? new Date(edit.resumed.savedAt).toLocaleString() : "",
              }),
              edit.resumed.others ? ` ${tx("그사이 다른 사람이 그중 {n}칸을 고쳐 저장했습니다. 화면에는 내 값이 보이고, 저장하면 내 값이 됩니다.", { n: num(edit.resumed.others) })}` : ""
            )
          : null,
        edit.on
          ? mk(
              "div",
              { class: "callout" },
              tx("계획 값은 모델의 '계획' 행에 넣습니다 — Production 은 {a} 부터, Sales 는 {b} 부터. 칸을 비우면 미입력입니다(Production 0, Sales 는 흐리게 보이는 초기값). 행 이름을 누르면 나머지 세부 행도 펼쳐집니다.", {
                a: editableFrom("prod", model.current),
                b: editableFrom("sales", model.current),
              }),
              " ",
              tx("Enter · ↑↓ 는 위아래 모델의 같은 달로, ←→ 는 옆 달로 갑니다. 엑셀에서 복사한 여러 칸을 붙여 넣을 수 있고, Ctrl+Z 로 입력을 되돌립니다.")
            )
          : null,
        mk(
          "div",
          { class: "kp-bar" },
          mk(
            "span",
            { class: "kp-tabs" },
            tab(tx("모델별 보기"), view.layout === "model", () => { view.layout = "model"; draw(true); }),
            tab(tx("항목별 보기"), view.layout === "item", () => { view.layout = "item"; draw(true); })
          ),
          mk("span", { class: "kp-tabs" }, years.map((year) => tab(`${year} ~ ${Number(year) + 1}`, year === view.year, () => { view.year = year; draw(true); }))),
          mk(
            "span",
            { class: "kp-tabs" },
            tab(tx("전체"), !view.vehicle, () => { view.vehicle = ""; draw(true); }),
            vehicles.map((vehicle) => tab(vehicle || tx("(차종 없음)"), vehicle === view.vehicle, () => { view.vehicle = vehicle; draw(true); }))
          ),
          mk("label", { class: "muted small" }, tx("검색"), " ", search),
          mk(
            "label",
            { class: "muted small", title: tx("보이는 기간에 Production 과 Sales 가 모두 0 인 모델입니다. 숨겨도 합계에는 들어 있습니다.") },
            inactive,
            " ",
            tx("생산·판매 계획 없는 모델 표시"),
            counts.hidden && !view.inactive ? ` ${tx("(숨김 {n})", { n: num(counts.hidden) })}` : ""
          ),
          mk("span", { class: "muted small" }, tx("모델 {n}개 표시", { n: num(counts.shown) }))
        ),
        mk(
          "div",
          { class: "kp-bar" },
          pair(tx("묶음"), () => setCollapsed(false), () => setCollapsed(true)),
          pair(tx("세부 행"), () => setOpen(true), () => setOpen(false)),
          view.layout === "item"
            ? mk(
                "span",
                { class: "kp-pair" },
                mk("span", { class: "muted small" }, tx("바로 가기")),
                ROWS.map((row) => mk("button", { class: `kp-chip kp-jump kp-${row.cls}`, type: "button", onclick: () => jump(`__item|${row.id}`) }, tx(row.label).split(" (")[0]))
              )
            : null
        ),
        table,
        mk(
          "p",
          { class: "muted small kp-foot" },
          tx("계산 대상 차량 중 PM 이 없는 차량 {a}대(Production 에 없음) · 입항월을 정할 수 없는 차량 {b}대(Arrival · In Transit 에 없음).", {
            a: num(model.skipped.noPm),
            b: num(model.skipped.noArrival),
          })
        )
      ),
      rejectedCard(model)
    );
    const wrap = box.querySelector(".kp-wrap");
    wrap.scrollTop = keep.top;
    wrap.scrollLeft = keep.left;
    window.scrollTo(keep.x, keep.y);
  };

  // ---- 펼치거나 접을 때 기준 줄을 화면의 같은 자리에 둔다 ----
  // 위쪽 묶음의 줄 수가 달라지면 스크롤 값이 같아도 보던 줄이 밀려난다. 그래서 기준 줄(누른 줄, 버튼이면 표에서 맨 위에 보이는 줄)이
  // 다시 그린 뒤에도 같은 높이에 오도록 표의 스크롤을 맞춘다.
  // 줄을 가리키는 값: 묶음의 key + 그 묶음 안에서 몇 번째 값 줄인지(펼침 행은 세지 않는다. 제목 줄은 -1)
  const describe = (tr) => {
    const tbody = tr.closest("tbody");
    return {
      card: tbody.querySelector("tr.card-row").dataset.card,
      index: [...tbody.querySelectorAll("tr.kp-row")].indexOf(tr),
      top: tr.getBoundingClientRect().top,
    };
  };
  const locate = (anchor) => {
    const title = [...box.querySelectorAll("tr.card-row")].find((tr) => tr.dataset.card === anchor.card);
    if (!title) return null;
    // 묶음이 접혀 값 줄이 없으면 제목 줄을 기준으로 삼는다
    return (anchor.index >= 0 && title.closest("tbody").querySelectorAll("tr.kp-row")[anchor.index]) || title;
  };
  // 표에서 머리글 바로 아래에 보이는 첫 줄
  const firstVisible = () => {
    const wrap = box.querySelector(".kp-wrap");
    if (!wrap) return null;
    const limit = wrap.getBoundingClientRect().top + wrap.querySelector("thead").offsetHeight;
    const tr = [...wrap.querySelectorAll("tr.card-row, tr.kp-row")].find((row) => row.getBoundingClientRect().bottom > limit + 1);
    return tr ? describe(tr) : null;
  };
  function drawKeeping(anchor) {
    draw();
    const now = anchor && locate(anchor);
    if (!now) return;
    const wrap = box.querySelector(".kp-wrap");
    // 줄의 위치는 창 좌표, 스크롤 값은 배율(CSS zoom)이 걸리기 전의 값이라 배율로 나눠 맞춘다
    const zoom = cssZoom(wrap) || 1;
    wrap.scrollTop += (now.getBoundingClientRect().top - anchor.top) / zoom;
    // 표의 스크롤만으로 다 맞추지 못하면(표의 맨 위나 맨 아래) 화면을 움직여 맞춘다
    const rest = now.getBoundingClientRect().top - anchor.top;
    if (Math.abs(rest) > 1) window.scrollBy(0, rest);
  }

  // ---- 계획 입력 ----
  // 칸의 값을 저장 대기에 올린다. 저장되어 있는 값과 같아지면 대기에서 뺀다
  const stage = (side, key, month, value) => {
    const saved = cellOf(data.plan[side].cells, key, month);
    const row = (edit.patch[side][key] ??= {});
    const before = (edit.base[side][key] ??= {});
    if (!(month in before)) before[month] = saved;
    if (value === saved) {
      delete row[month];
      delete before[month];
    } else row[month] = value;
    if (!Object.keys(row).length) delete edit.patch[side][key];
    if (!Object.keys(before).length) delete edit.base[side][key];
  };

  // 편집을 시작한다: 그사이 다른 사람이 저장했을 수 있으므로 계획 값을 다시 읽는다
  async function startEdit() {
    if (edit.saving) return;
    edit.saving = true;
    draw();
    try {
      data.plan = await loadPlan({ refresh: true });
      edit.on = usable("prod") || usable("sales");
    } catch (err) {
      console.error(err);
      toast(tx("계획 값을 불러오지 못했습니다"), `${err.status ?? ""} ${err.message ?? ""}`.trim());
    } finally {
      edit.saving = false;
      if (root.isConnected) {
        compute();
        draw();
      }
    }
  }

  const leave = () => {
    resetEdit();
    compute();
    draw();
  };

  // 두 사람이 같은 칸을 고쳤다: 그 칸만 보여 주고 어느 값을 남길지 묻는다
  function openConflict(overlaps) {
    const labelOf = new Map(model.groups.map((group) => [group.key, group.label]));
    const shown = (value) => (value == null ? tx("미입력") : num(value));
    openModal(
      tx("계획 값 충돌"),
      [
        mk("p", null, tx("그사이 다른 사람이 같은 칸 {n}개를 고쳐 저장했습니다. 겹치지 않은 칸은 최신 내용에 그대로 합쳐집니다.", { n: num(overlaps.length) })),
        mk(
          "table",
          { class: "tbl compact" },
          mk("thead", null, mk("tr", null, mk("th", null, tx("구분")), mk("th", null, "Model"), mk("th", null, tx("월")), mk("th", { class: "num" }, tx("저장된 값")), mk("th", { class: "num" }, tx("내 값")))),
          mk(
            "tbody",
            null,
            overlaps.map((cell) =>
              mk(
                "tr",
                null,
                mk("td", null, SIDE_LABEL[cell.side]),
                mk("td", null, labelOf.get(cell.key) ?? cell.key),
                mk("td", { class: "mono" }, cell.month),
                mk("td", { class: "num" }, shown(cell.theirs)),
                mk("td", { class: "num" }, shown(cell.mine))
              )
            )
          )
        ),
      ],
      [
        mk("button", { class: "btn", type: "button", onclick: closeModal }, tx("계속 편집")),
        mk(
          "button",
          {
            class: "btn",
            type: "button",
            onclick: () => {
              closeModal();
              // 겹친 칸의 내 입력을 버리고 나머지를 저장한다
              for (const side of PLAN_SIDES) {
                const own = overlaps.filter((cell) => cell.side === side);
                edit.patch[side] = withoutCells(edit.patch[side], own);
                edit.base[side] = withoutCells(edit.base[side], own);
              }
              keepDraft();
              if (pendingCount()) save(false);
              else {
                leave();
                toast(tx("계획 저장"), tx("겹친 칸은 저장된 값을 그대로 두었습니다."));
              }
            },
          },
          tx("저장된 값 유지")
        ),
        mk(
          "button",
          {
            class: "btn primary",
            type: "button",
            onclick: () => {
              closeModal();
              save(true);
            },
          },
          tx("내 값으로 저장")
        ),
      ]
    );
  }

  // 저장 대기를 쪽마다 저장한다. mine = 다른 사람과 겹친 칸도 내 값으로 쓴다
  async function save(mine) {
    if (edit.saving) return;
    edit.saving = true;
    draw();
    const overlaps = [];
    const failures = [];
    let savedCells = 0;
    let merged = false;
    try {
      for (const side of PLAN_SIDES) {
        const cells = countCells(edit.patch[side]);
        if (!cells) continue;
        const res = await savePlan(side, edit.patch[side], { base: edit.base[side], mine });
        if (res.ok) {
          savedCells += cells;
          merged ||= res.merged;
          edit.patch[side] = {};
          edit.base[side] = {};
        } else if (res.overlaps.length) overlaps.push(...res.overlaps.map((cell) => ({ ...cell, side })));
        else failures.push(`${planFileName(side)}: ${res.code === "unavailable" ? tx("쓸 수 없는 파일입니다") : res.code}`);
      }
    } catch (err) {
      console.error(err);
      failures.push(`${err.status ?? ""} ${err.message ?? ""}`.trim());
    } finally {
      edit.saving = false;
      keepDraft(); // 저장한 쪽의 칸은 초안에서 빠진다
    }
    // 저장하는 동안 최신 내용을 다시 읽었을 수 있다
    data.plan = await loadPlan().catch(() => data.plan);
    if (!pendingCount()) resetEdit();
    if (!root.isConnected) return;
    compute();
    draw();
    // 저장한 값은 되돌리기로 돌아가지 않는다
    if (savedCells) edit.history = [];
    setBar();
    if (savedCells) toast(tx("계획 저장"), merged ? tx("{n}칸 · 그사이 저장된 다른 사람의 변경과 합쳤습니다.", { n: num(savedCells) }) : tx("{n}칸", { n: num(savedCells) }));
    if (failures.length) toast(tx("저장 실패"), failures.join(" / "));
    if (overlaps.length) openConflict(overlaps);
  }

  function finish() {
    if (!pendingCount()) {
      leave();
      return;
    }
    openModal(
      tx("계획 저장"),
      [
        mk("p", null, tx("계획 값 {n}칸의 수정을 저장합니다.", { n: num(pendingCount()) })),
        PLAN_SIDES.filter((side) => countCells(edit.patch[side])).map((side) =>
          mk("p", { class: "muted small" }, `${SIDE_LABEL[side]} ${tx("{n}칸", { n: num(countCells(edit.patch[side])) })} → (${ENV.label}) ${planFileName(side)}`)
        ),
      ],
      [
        mk("button", { class: "btn", type: "button", onclick: closeModal }, tx("취소")),
        mk(
          "button",
          {
            class: "btn primary",
            type: "button",
            onclick: () => {
              closeModal();
              save(false);
            },
          },
          tx("저장")
        ),
      ]
    );
  }

  function cancel() {
    if (!pendingCount()) {
      leave();
      return;
    }
    openModal(
      tx("변경 취소"),
      mk("p", null, tx("저장 대기 {n}건을 버리고 편집을 끝냅니다. 저장된 값은 바뀌지 않습니다.", { n: num(pendingCount()) })),
      [
        mk("button", { class: "btn", type: "button", onclick: closeModal }, tx("계속 편집")),
        mk(
          "button",
          {
            class: "btn primary",
            type: "button",
            onclick: () => {
              closeModal();
              leave();
            },
          },
          tx("변경 버리기")
        ),
      ]
    );
  }

  // 입력칸의 값이 바뀌었다(칸을 벗어나거나 Enter). 표는 커서가 다음 칸에 자리 잡은 뒤에 다시 그린다
  box.addEventListener("change", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.classList.contains("kp-in") || !edit.on) return;
    const key = input.closest("tr").dataset.key;
    const { side, month } = input.dataset;
    const parsed = parsePlanValue(input.value);
    if (parsed.error) {
      toast(tx("입력 불가"), tx("계획 값은 0 ~ {n} 의 정수입니다.", { n: num(MAX_PLAN) }));
      input.value = enteredOf(side, key, month) ?? "";
      return;
    }
    if (!enter([{ side, key, month, value: parsed.value }])) {
      input.value = parsed.value ?? ""; // 값은 같고 적은 모양만 다르다(예: 앞의 0)
      return;
    }
    setTimeout(redrawTable, 0);
  });

  // 칸들에 값을 넣고(저장 대기) 되돌리기 기록에 한 번으로 남긴다. 달라진 칸이 없으면 false
  function enter(cells) {
    const changed = cells.filter((cell) => enteredOf(cell.side, cell.key, cell.month) !== cell.value);
    if (!changed.length) return false;
    edit.history.push(changed.map((cell) => ({ side: cell.side, key: cell.key, month: cell.month, before: enteredOf(cell.side, cell.key, cell.month) })));
    if (edit.history.length > HISTORY_LIMIT) edit.history.shift();
    for (const cell of changed) stage(cell.side, cell.key, cell.month, cell.value);
    keepDraft();
    compute();
    setBar();
    return true;
  }

  // 표의 입력칸(그려진 순서)
  const inputsOf = (side, month) => [...box.querySelectorAll(".kp-tbl input.kp-in")].filter((node) => node.dataset.side === side && (!month || node.dataset.month === month));
  const findInput = (side, key, month) => inputsOf(side, month).find((node) => node.closest("tr").dataset.key === key);
  // 입력칸에 커서를 두고, 머리글이나 항목 열에 가려 있으면 표를 움직여 보이게 한다
  function focusInput(input) {
    input.focus();
    input.select();
    const wrap = input.closest(".kp-wrap");
    const zoom = cssZoom(wrap) || 1;
    const cell = input.closest("td").getBoundingClientRect();
    const area = wrap.getBoundingClientRect();
    const top = area.top + wrap.querySelector("thead").getBoundingClientRect().height;
    const left = area.left + wrap.querySelector("thead th.lbl").getBoundingClientRect().width;
    if (cell.top < top) wrap.scrollTop -= (top - cell.top) / zoom;
    if (cell.left < left) wrap.scrollLeft -= (left - cell.left) / zoom;
  }

  // 직전 입력을 되돌린다
  function undo() {
    if (edit.saving) return;
    const last = edit.history.pop();
    if (!last) return;
    for (const cell of [...last].reverse()) stage(cell.side, cell.key, cell.month, cell.before);
    keepDraft();
    compute();
    redrawTable();
    const input = findInput(last[0].side, last[0].key, last[0].month);
    if (input) focusInput(input);
  }

  // 키보드: Enter · ↑↓ = 위아래 모델의 같은 달(같은 쪽의 계획 줄), ←→ = 옆 달, Ctrl+Z = 되돌리기
  box.addEventListener("keydown", (event) => {
    if (!edit.on || event.isComposing) return;
    const input = event.target instanceof HTMLInputElement && event.target.classList.contains("kp-in") ? event.target : null;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
      // 칸에 치던 글이 남아 있으면 브라우저가 그 글을 되돌리게 둔다
      if (input) {
        const parsed = parsePlanValue(input.value);
        if (parsed.error || parsed.value !== enteredOf(input.dataset.side, input.closest("tr").dataset.key, input.dataset.month)) return;
      }
      event.preventDefault();
      undo();
      return;
    }
    if (!input || event.ctrlKey || event.metaKey || event.altKey) return;
    const { side, month } = input.dataset;
    let target = null;
    if (event.key === "Enter" || event.key === "ArrowDown" || event.key === "ArrowUp") {
      const column = inputsOf(side, month);
      const step = event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey) ? -1 : 1;
      target = column[column.indexOf(input) + step];
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      // 글 안에서 커서를 옮길 수 있을 때는 그대로 둔다(전체가 선택되어 있거나 커서가 끝에 있을 때만 옆 칸으로)
      const all = input.selectionStart === 0 && input.selectionEnd === input.value.length;
      const atEdge = event.key === "ArrowLeft" ? input.selectionEnd === 0 : input.selectionStart === input.value.length;
      if (!all && !atEdge) return;
      const line = [...input.closest("tr").querySelectorAll("input.kp-in")];
      target = line[line.indexOf(input) + (event.key === "ArrowLeft" ? -1 : 1)];
    } else return;
    event.preventDefault();
    if (target) focusInput(target);
    // 더 갈 칸이 없는 Enter 는 그 자리에서 값을 넣는다
    else if (event.key === "Enter") input.dispatchEvent(new Event("change", { bubbles: true }));
  });

  // 붙여넣기: 여러 칸이면 커서가 있는 칸을 왼쪽 위로 삼아 오른쪽(달) · 아래(화면에 보이는 모델 순서)로 채운다
  box.addEventListener("paste", (event) => {
    const input = event.target instanceof HTMLInputElement && event.target.classList.contains("kp-in") ? event.target : null;
    if (!input || !edit.on) return;
    const grid = clipboardGrid(event.clipboardData?.getData("text/plain") ?? "");
    if (grid.length <= 1 && (grid[0]?.length ?? 0) <= 1) return; // 한 칸은 보통의 붙여넣기
    event.preventDefault();
    const { side, month } = input.dataset;
    const startKey = input.closest("tr").dataset.key;
    const column = inputsOf(side, month);
    const rows = column.slice(column.indexOf(input)).map((node) => node.closest("tr"));
    const line = [...input.closest("tr").querySelectorAll("input.kp-in")];
    const months = line.slice(line.indexOf(input)).map((node) => node.dataset.month);
    const { cells, skipped } = pasteCells(grid, rows.map((tr) => tr.dataset.key), months);
    const labelOf = new Map(model.groups.map((group) => [group.key, group.label]));
    const used = [...new Set(cells.map((cell) => cell.key))];
    const usedMonths = [...new Set(cells.map((cell) => cell.month))].sort();
    const refocus = () => {
      const again = findInput(side, startKey, month);
      if (again) focusInput(again);
    };
    openModal(
      tx("여러 칸 붙여넣기"),
      [
        mk("p", null, tx("{s} 계획에 {n}칸을 넣습니다. 복사한 범위는 {r}줄 × {c}칸입니다.", { s: SIDE_LABEL[side], n: num(cells.length), r: num(grid.length), c: num(Math.max(...grid.map((row) => row.length))) })),
        cells.length
          ? mk(
              "p",
              { class: "muted small" },
              tx("화면에 보이는 모델 순서대로 채웁니다 — 모델 {n}개: {a} ~ {b} · 달: {from} ~ {to}", {
                n: num(used.length),
                a: labelOf.get(used[0]) ?? "",
                b: labelOf.get(used[used.length - 1]) ?? "",
                from: usedMonths[0],
                to: usedMonths[usedMonths.length - 1],
              })
            )
          : null,
        skipped.outside || skipped.invalid || skipped.blank
          ? mk(
              "p",
              { class: skipped.outside || skipped.invalid ? "error small" : "muted small" },
              tx("건너뛰는 칸 — 채울 모델이나 달이 없음 {a} · 0 ~ {max} 의 정수가 아님 {b} · 빈 칸 {c}(그대로 둡니다)", { a: num(skipped.outside), b: num(skipped.invalid), c: num(skipped.blank), max: num(MAX_PLAN) })
            )
          : null,
        mk("p", { class: "muted small" }, tx("엑셀의 모델 순서가 화면과 같은지 확인하세요. 검색 · 차종으로 숨기거나 접은 모델은 건너뜁니다. Ctrl+Z 로 한 번에 되돌릴 수 있습니다.")),
      ],
      [
        mk(
          "button",
          {
            class: "btn",
            type: "button",
            onclick: () => {
              closeModal();
              refocus();
            },
          },
          tx("취소")
        ),
        mk(
          "button",
          {
            class: "btn primary",
            type: "button",
            disabled: !cells.length,
            onclick: () => {
              closeModal();
              if (enter(cells.map((cell) => ({ ...cell, side })))) redrawTable();
              refocus();
            },
          },
          tx("붙여넣기")
        ),
      ]
    );
  });

  box.addEventListener("click", (event) => {
    const linked = event.target.closest("td.lnk[data-href]");
    if (linked) {
      window.location.hash = linked.dataset.href;
      return;
    }
    const toggle = event.target.closest("td[data-tog]");
    if (toggle) {
      const anchor = describe(toggle.closest("tr"));
      view.open[toggle.dataset.tog] = !view.open[toggle.dataset.tog];
      drawKeeping(anchor);
      return;
    }
    const cell = event.target.closest("td.drill");
    if (cell) {
      // 줄의 key → 그 줄에 든 모델 행. 합계 줄은 화면에서 숨긴 모델도 포함한다(합계 숫자와 같게)
      const key = cell.closest("tr").dataset.key;
      const section = model.sections.find((s) => sectionKey(s.vehicle) === key);
      const single = model.groups.find((g) => g.key === key);
      let target = null;
      if (key === TOTAL_KEY) target = [tx("전체 합계"), model.groups];
      else if (section) target = [tx("{v} 합계", { v: section.vehicle || tx("(차종 없음)") }), section.groups];
      else if (single) target = [single.label, [single]];
      if (target) openCell(model, target[0], target[1], cell.dataset.row, cell.dataset.month, cell.dataset.part);
      return;
    }
    const card = event.target.closest("tr.card-row");
    if (card) {
      const key = card.dataset.card;
      const anchor = describe(card);
      if (view.collapsed.has(key)) view.collapsed.delete(key);
      else view.collapsed.add(key);
      drawKeeping(anchor);
    }
  });

  root.replaceChildren(box);
  draw();
}

function message(root, text, isError, retry, link) {
  root.replaceChildren(
    mk(
      "div",
      { class: "card notice-card" },
      mk("p", { class: isError ? "error" : null }, text),
      link ? mk("p", null, mk("a", { href: "#/settings?tab=base" }, tx("마스터 · 설정의 기준값 탭 →"))) : null,
      retry ? mk("button", { class: "btn", type: "button", onclick: retry }, tx("다시 시도")) : null
    )
  );
}

async function load(root, refresh) {
  message(root, tx("차량 데이터를 불러오는 중..."));
  const retry = () => load(root, true);
  try {
    // 저장 대기 중인 입력이 있으면 계획 값은 다시 읽지 않는다(편집을 시작할 때 읽은 것을 기준으로 겹침을 가린다)
    const [vehicleData, models, settings, plan] = await Promise.all([
      loadVehicles({ refresh }),
      loadModelMaster({ refresh }),
      loadSettings({ refresh }),
      loadPlan({ refresh: refresh && !pendingCount() }),
    ]);
    if (!root.isConnected) return; // 불러오는 동안 다른 화면으로 옮겨 갔다
    // 기준값이 없거나 형식이 맞지 않으면 계산하지 않는다
    if (settings.missing) {
      message(root, tx("기준값 파일이 없습니다. Modify 폴더에 {f} 파일을 올린 뒤 다시 시도하세요.", { f: settingsFileName() }), true, retry);
      return;
    }
    if (!settings.data || settings.wrongEnv || checkSettings(settings.data).length) {
      message(root, tx("기준값에 형식이 맞지 않는 항목이 있어 계산할 수 없습니다. 기준값 탭에서 확인하세요."), true, retry, true);
      return;
    }
    build(root, { vehicles: vehicleData.vehicles, loadedAt: vehicleData.loadedAt, models, settings: settings.data, plan });
  } catch (err) {
    console.error(err);
    if (!root.isConnected) return;
    message(root, `${tx("차량 데이터를 불러오지 못했습니다.")} ${err.status ?? ""} ${err.message ?? ""}`, true, retry);
  }
}

// 저장 대기를 이 브라우저에 보관하지 못한 채로 창을 닫거나 새로 고치면 브라우저가 한 번 묻는다(보관했으면 다시 열 때 이어진다).
window.addEventListener("beforeunload", (event) => {
  if (!pendingCount() || edit.keptAt) return;
  event.preventDefault();
  event.returnValue = "";
});

export const kufriPage = {
  render(root) {
    const box = mk("div");
    root.append(box);
    load(box, false);
  },
};
