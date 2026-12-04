// KUFRI 발행 — 마감월의 KUFRI 계산 결과를 발행본으로 저장한다(KUFRI 대시보드가 읽는다).
//   월말 마감(logistics-closing.js)이 재고 마감에 이어 같이 발행하고, KUFRI 화면의 "발행" 버튼으로 발행만 다시 할 수도 있다.
// 발행 계산의 기준일은 마감월 다음 달 1일이다. Current Status 는 누른 순간의 값이므로,
// 다음 달의 상태 갱신을 반영하기 전에 발행해야 월말의 상태가 남는다.
import { mk } from "../lib/dom.js";
import { ENV } from "../lib/config.js";
import { tx } from "../app/i18n.js";
import { openModal, closeModal, toast } from "../app/ui.js";
import { baseDate } from "../app/base-date.js";
import { num } from "../app/charts.js";
import { addMonths, monthOf } from "../domain/dates.js";
import { loadModelMaster } from "../data/masters.js";
import { loadSettings, checkSettings } from "../data/settings-store.js";
import { loadLatestOfficial } from "../data/kufri-version-store.js";
import { buildReport, saveReport, nextRevision, reportFileName, reportFolders } from "../data/kufri-report-store.js";

const commLink = (list) => `#/logistics?comm=${list.map((v) => encodeURIComponent(v.commission_no)).join(",")}`;

/**
 * 발행할 내용을 만든다(저장하지 않는다).
 * @param {object[]} vehicles 차량 목록
 * @param {string} month 마감월
 * @returns {Promise<{report: object, checks: object, revision: number, official: string} | {skip: string}>}
 *   official = 계획 값으로 쓴 정식본의 이름(정식본이 없으면 빈 글 — 계획 값 없이 계산한다).
 *   skip = 발행할 수 없는 까닭(기준값 파일이 없거나 형식이 맞지 않는다)
 */
export async function prepareReport(vehicles, month) {
  // 계획 값은 가장 최근 정식본의 것으로 계산한다(그사이 새 정식본이 저장되었을 수 있어 다시 읽는다)
  const [models, settings, official] = await Promise.all([loadModelMaster(), loadSettings(), loadLatestOfficial({ refresh: true })]);
  if (settings.missing) return { skip: tx("기준값 파일이 없습니다.") };
  if (!settings.data || settings.wrongEnv || checkSettings(settings.data).length) return { skip: tx("기준값에 형식이 맞지 않는 항목이 있습니다.") };
  const plan = { prod: official?.data.plan.prod ?? {}, sales: official?.data.plan.sales ?? {} };
  const built = buildReport({ vehicles, models, settings: settings.data, month, publishedAt: baseDate(), plan });
  return { ...built, revision: await nextRevision(month), official: official?.name ?? "" };
}

/**
 * 확인 창에 넣는 안내: 무엇을 어디에 쓰는지와, 발행하기 전에 확인할 것.
 * @param {string} month 마감월
 * @param {{report: object, checks: object, revision: number} | {skip: string}} prepared prepareReport 의 결과
 * @returns {HTMLElement[]}
 */
export function publishNotes(month, prepared) {
  if (prepared.skip) return [mk("p", { class: "error small" }, `${tx("KUFRI 는 발행하지 않습니다.")} ${prepared.skip}`)];
  const { checks, revision, official } = prepared;
  const listLink = (list) => mk("a", { href: commLink(list), onclick: closeModal }, tx("Logistics 에서 보기"));
  return [
    mk(
      "p",
      { class: "muted small" },
      tx("KUFRI 발행: {m} 까지는 실적, {n} 부터는 산출로 계산해 저장합니다. Current Status 는 지금의 값입니다.", { m: month, n: addMonths(month, 1) })
    ),
    official
      ? mk("p", { class: "muted small" }, tx("계획 값: 정식본 {f}", { f: official }))
      : mk("div", { class: "callout warn" }, tx("정식본이 없어 계획 값 없이 계산합니다. KUFRI Save 에서 정식본을 저장한 뒤 발행하세요.")),
    revision > 1 ? mk("p", { class: "muted small" }, tx("이 달은 이미 발행했습니다. 새 발행본(r{n})으로 저장하고 앞의 발행본은 남깁니다.", { n: revision })) : null,
    checks.early.length
      ? mk(
          "div",
          { class: "callout warn" },
          tx("상태가 In Production 인데 PM 이 {m} 보다 뒤인 차량이 {n}대 있습니다. 다음 달의 상태 갱신이 먼저 반영된 것으로, 월말에는 Ordered(Fixed) 였을 수 있습니다.", {
            m: month,
            n: num(checks.early.length),
          }),
          " ",
          listLink(checks.early)
        )
      : null,
    checks.flowStock == null
      ? null
      : mk(
          "p",
          { class: "muted small" },
          tx("재고 대조: 상태가 Bonded Stock · OH Stock 인 차량 {a}대 · KUFRI 표의 {m} OH Stock {b}대.", {
            a: num(checks.statusStock),
            b: num(checks.flowStock),
            m: month,
          })
        ),
    checks.mismatched.length
      ? mk(
          "div",
          { class: "callout warn" },
          tx("두 기준 중 한쪽에만 들어간 차량이 {n}대 있습니다. 입항 정보(ATA 등)나 Sales Month 가 비어 있는지 확인하세요.", { n: num(checks.mismatched.length) }),
          " ",
          listLink(checks.mismatched)
        )
      : null,
    mk("p", { class: "muted small" }, `${tx("발행 파일")}(${ENV.label}): ${reportFileName(month, revision)}`),
    mk("p", { class: "muted small" }, `${tx("저장 폴더")}: ${reportFolders(month).join(" → ")}`),
  ].filter(Boolean);
}

/**
 * 발행본을 저장하고 결과를 알린다.
 * @param {object} report prepareReport 의 report
 * @returns {Promise<boolean>} 화면(R-Download)에 나오게 저장했으면 true
 */
export async function publishReport(report) {
  const result = await saveReport(report);
  if (!result.ok) {
    toast(tx("KUFRI 발행본을 저장하지 못했습니다"), result.code);
    return false;
  }
  if (!result.copied) {
    toast(
      tx("KUFRI 발행본을 R-Download 폴더에 복사하지 못했습니다"),
      `${result.code} · ${tx("Modify 폴더에는 저장되었습니다. 복사되지 않으면 KUFRI 대시보드에 나오지 않습니다. 다시 발행하세요.")}`
    );
    return false;
  }
  toast(tx("{m} KUFRI 발행 완료", { m: report.month }), `r${result.revision}`);
  return true;
}

let running = false;

/**
 * KUFRI 화면의 "발행" — 마감할 달을 고르고 확인하면 발행한다.
 * @param {object[]} vehicles 화면의 차량 행 전체
 */
export function openPublish(vehicles) {
  if (running) return;
  const thisMonth = monthOf(baseDate());
  const lastMonth = addMonths(thisMonth, -1);
  const select = mk(
    "select",
    null,
    mk("option", { value: lastMonth }, tx("{m} (지난달)", { m: lastMonth })),
    mk("option", { value: thisMonth }, tx("{m} (이번 달)", { m: thisMonth }))
  );
  const about = mk("div");
  const confirm = mk("button", { class: "btn primary", type: "button", disabled: true }, tx("발행하기"));
  let prepared = null;
  let turn = 0;
  const describe = async () => {
    const mine = ++turn;
    const month = select.value;
    prepared = null;
    confirm.disabled = true;
    about.replaceChildren(mk("p", { class: "muted small" }, tx("발행할 내용을 계산하는 중...")));
    let next;
    try {
      next = await prepareReport(vehicles, month);
    } catch (err) {
      console.error(err);
      if (mine === turn) about.replaceChildren(mk("p", { class: "error small" }, `${tx("발행할 내용을 만들지 못했습니다.")} ${err.status ?? ""}`.trim()));
      return;
    }
    if (mine !== turn) return;
    prepared = next;
    confirm.disabled = Boolean(next.skip);
    about.replaceChildren(...publishNotes(month, next));
  };
  select.addEventListener("change", describe);
  confirm.addEventListener("click", async () => {
    if (!prepared?.report || running) return;
    const { report } = prepared;
    running = true;
    closeModal();
    try {
      if (await publishReport(report)) window.location.hash = `#/kufri-report?m=${report.month}`;
    } catch (err) {
      console.error(err);
      toast(tx("저장 실패"), `${err.status ?? ""} ${err.message ?? ""}`.trim());
    } finally {
      running = false;
    }
  });

  openModal(
    tx("KUFRI 발행"),
    [
      mk("p", null, mk("label", null, tx("마감할 달"), " ", select)),
      mk("p", { class: "muted small" }, tx("월말 마감을 하면 KUFRI 도 같이 발행됩니다. 여기서는 KUFRI 만 다시 발행합니다.")),
      about,
    ],
    [mk("button", { class: "btn", type: "button", onclick: closeModal }, tx("취소")), confirm]
  );
  describe();
}
