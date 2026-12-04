// KUFRI 발행 — 마감월의 KUFRI 계산 결과를 파일로 남기고(발행본) 다시 읽는다. Executive KUFRI 화면은 이 파일만 읽는다
// (차량 List 에서 실시간으로 바뀌는 수치와 섞이지 않게).
//   파일: kufri-report.<환경>.<YYYY-MM>-closing.r<번호>.json(마감월 뒤에 마감 표시) — 다시 발행하면 번호가 올라가고 앞의 것은 그대로 남는다(이력).
//   Modify 폴더의 "KUFRI Report/<연도>" 폴더에 쓰고 R-Download 폴더의 같은 이름 폴더에 복사한다. 화면은 R-Download 것을 읽는다.
//   발행본에는 차량 한 대씩의 정보는 넣지 않는다(모델별 대수와 월별 계산 결과만).
//   계산에 쓴 계획 값(발행할 때 저장되어 있던 Production · Sales 계획)도 같이 남긴다 — 그 시점의 계획을 다시 볼 수 있게.
// 누가 · 언제 저장했는지는 SharePoint 의 수정한 사람 · 버전 기록에 남는다.
import { listFolder, ensureFolder, readJsonFile, writeJsonFile } from "../lib/sharepoint.js";
import { SHAREPOINT, ENV_NAME } from "../lib/config.js";
import { addMonths } from "../domain/dates.js";
import { STATUS } from "../domain/status.js";
import { SUM_KEYS, placeVehicle } from "../domain/kufri.js";
import { pipelineCounts, pipelineColumn } from "../domain/kufri-report.js";
import { buildKufri } from "./kufri-source.js";

const SCHEMA_VERSION = 1;
// 발행본에 같이 남기는 기준값(재고월수 칸의 색과 Stock level criteria, Group Stock Flow 의 Max OH stock 에 쓴다)
export const LIMIT_KEYS = ["optimalOhLevel", "optimalItLevel", "optimalGroupLevel", "levelToleranceGood", "levelToleranceWarn", "overstockLimit"];
const SUBFOLDER = "KUFRI Report";
const YEAR_PATTERN = /^\d{4}$/;
const FILE_PATTERN = new RegExp(`^kufri-report\\.${ENV_NAME}\\.(\\d{4}-\\d{2})-closing\\.r(\\d+)\\.json$`);
const fileName = (month, revision) => `kufri-report.${ENV_NAME}.${month}-closing.r${revision}.json`;
const yearOf = (month) => month.slice(0, 4);
const rootOf = (base) => `${base}/${SUBFOLDER}`;
const folderOf = (base, month) => `${rootOf(base)}/${yearOf(month)}`;
// 폴더가 아직 없으면(한 번도 발행하지 않았다) 빈 목록
const listOrEmpty = (folder) =>
  listFolder(folder).catch((err) => {
    if (err?.status === 404) return [];
    throw err;
  });

/** 발행본 파일 이름(확인 창에 보여 준다) */
export const reportFileName = fileName;
/** 발행본을 쓰는 폴더(확인 창에 보여 준다). 앞의 것에 먼저 쓴다 */
export const reportFolders = (month) => [folderOf(SHAREPOINT.folders.modify, month), folderOf(SHAREPOINT.folders.readDownload, month)];

/** 발행 계산의 기준일: 마감월 다음 달 1일. 언제 누르든 마감월까지는 실적, 그 다음 달부터 산출이 된다 */
export const reportBaseDate = (month) => `${addMonths(month, 1)}-01`;

// 폴더(base) 아래의 발행본: 달 → 번호 목록(큰 번호가 먼저)
async function revisionsIn(base) {
  const years = (await listOrEmpty(rootOf(base))).filter((item) => item.folder && YEAR_PATTERN.test(item.name ?? "")).map((item) => item.name);
  const folders = await Promise.all(years.map((year) => listOrEmpty(`${rootOf(base)}/${year}`)));
  const byMonth = new Map();
  for (const item of folders.flat()) {
    const found = FILE_PATTERN.exec(item.name ?? "");
    if (!found) continue;
    if (!byMonth.has(found[1])) byMonth.set(found[1], []);
    byMonth.get(found[1]).push(Number(found[2]));
  }
  for (const list of byMonth.values()) list.sort((a, b) => b - a);
  return byMonth;
}

let published; // 화면이 읽는 발행본 목록
const loaded = new Map(); // "달|번호" → 읽은 발행본

/**
 * 발행된 달과 그 달의 발행본 번호. 최근 달이 먼저, 번호는 큰 것(최근)이 먼저다.
 * @returns {Promise<Array<{month: string, revisions: number[]}>>}
 */
export function listReports(options = {}) {
  if (options.refresh) published = undefined;
  published ??= revisionsIn(SHAREPOINT.folders.readDownload)
    .then((byMonth) =>
      [...byMonth]
        .map(([month, revisions]) => ({ month, revisions }))
        .sort((a, b) => (a.month < b.month ? 1 : -1))
    )
    .catch((err) => {
      published = undefined; // 실패한 결과는 남기지 않는다
      throw err;
    });
  return published;
}

/**
 * 그 달을 지금 발행하면 붙는 번호. 쓰는 쪽(Modify) 폴더와 읽는 쪽 폴더에 있는 번호 중 가장 큰 것의 다음이다.
 * @returns {Promise<number>}
 */
export async function nextRevision(month) {
  const [written, shown] = await Promise.all([revisionsIn(SHAREPOINT.folders.modify), revisionsIn(SHAREPOINT.folders.readDownload)]);
  return Math.max(0, ...(written.get(month) ?? []), ...(shown.get(month) ?? [])) + 1;
}

// 나중에 더해진 배열(발행본에 없으면 0 으로 채운다 — 예전 발행본도 계속 열리게)
const ADDED_KEYS = ["prodDummy"];
const withAdded = (data) => {
  if (!data || typeof data !== "object" || !Array.isArray(data.months) || !Array.isArray(data.groups)) return data;
  for (const group of data.groups) {
    if (!group?.result || typeof group.result !== "object") continue;
    for (const key of ADDED_KEYS) group.result[key] ??= data.months.map(() => 0);
  }
  return data;
};

const isReport = (data) =>
  Boolean(data) &&
  typeof data === "object" &&
  data.environment === ENV_NAME &&
  typeof data.month === "string" &&
  Array.isArray(data.months) &&
  Array.isArray(data.groups) &&
  data.groups.every((g) => g && typeof g === "object" && g.pipeline && g.result && SUM_KEYS.every((key) => Array.isArray(g.result[key])));

/**
 * 발행본 하나를 읽는다.
 * @returns {Promise<null | object>} 파일이 없거나 모양이 다르면 null. 모양은 buildReport 의 결과와 같다
 */
export function loadReport(month, revision) {
  const key = `${month}|${revision}`;
  if (!loaded.has(key)) {
    const reading = readJsonFile(`${folderOf(SHAREPOINT.folders.readDownload, month)}/${fileName(month, revision)}`)
      .then((file) => (isReport(withAdded(file?.data)) ? file.data : null))
      .catch((err) => {
        loaded.delete(key);
        throw err;
      });
    loaded.set(key, reading);
  }
  return loaded.get(key);
}

/**
 * 발행본의 내용과, 발행하기 전에 확인할 것을 만든다(저장하지 않는다).
 * @param {object} source
 * @param {object[]} source.vehicles 차량 목록(loadVehicles)
 * @param {object[]} source.models Model Master 행
 * @param {object} source.settings 기준값
 * @param {string} source.month 마감월 "YYYY-MM"
 * @param {string} source.publishedAt 발행한 날 "YYYY-MM-DD"
 * @param {{prod?: object, sales?: object}} [source.plan] 계획 값(모델 행 key → 월 → 수량). 계산에 쓰고 발행본에 그대로 남긴다
 * @returns {{report: object, checks: {statusStock: number, flowStock: number, mismatched: object[], early: object[]}}}
 *   report = 발행본(번호는 저장할 때 붙인다).
 *   checks.statusStock = 상태가 Bonded Stock · OH Stock 인 대수(D), flowStock = KUFRI 표의 마감월 OH Stock,
 *   mismatched = 둘 중 한쪽에만 들어간 차량, early = 상태는 In Production 인데 PM 이 마감월보다 뒤인 차량
 *   (다음 달의 상태 갱신이 먼저 반영됐다 — 월말에는 Ordered(Fixed) 였을 수 있다)
 */
export function buildReport({ vehicles, models, settings, month, publishedAt, plan }) {
  const baseDate = reportBaseDate(month);
  const model = buildKufri({ vehicles, models, settings, today: baseDate, plan });
  const at = model.months.indexOf(month);

  const mismatched = [];
  const early = [];
  // Ordered(Fixed) 차량의 생산월 범위(리포트의 A 카드에 적는다)
  const fixedPm = [];
  for (const group of model.groups) {
    for (const x of group.inputs) {
      if (x.status === STATUS.ORDERED_FIXED && x.pm) fixedPm.push(x.pm);
      const place = placeVehicle(x, model.planFrom, model.current);
      const inFlow = Boolean(place?.counted && place.arrival && place.arrival <= month && !(x.sales && x.sales <= month));
      if (inFlow !== (pipelineColumn(x.status) === "d")) mismatched.push(x.v);
      if (x.status === STATUS.IN_PRODUCTION && x.pm && x.pm > month) early.push(x.v);
    }
  }

  const groups = model.groups.map((group) => ({
    key: group.key,
    gen: group.gen,
    vehicle: group.vehicle,
    label: group.label,
    lead: group.lead,
    leadYear: group.leadYear,
    active: group.active,
    pipeline: pipelineCounts(group.inputs),
    result: { ...Object.fromEntries(SUM_KEYS.map((key) => [key, group.result[key]])), open: group.result.open },
  }));
  const report = {
    schemaVersion: SCHEMA_VERSION,
    environment: ENV_NAME,
    month,
    publishedAt,
    baseDate,
    // 발행할 때의 재고월수 등급 기준(적정 재고월수와 허용 폭)
    limits: Object.fromEntries(LIMIT_KEYS.map((key) => [key, typeof settings[key] === "number" ? settings[key] : null])),
    months: model.months,
    current: model.current,
    planFrom: model.planFrom,
    fixedProduction: fixedPm.length ? { from: fixedPm.reduce((a, b) => (a < b ? a : b)), to: fixedPm.reduce((a, b) => (a > b ? a : b)) } : null,
    groups,
    // 계산에 쓴 계획 값의 원본(사람이 넣은 칸만. 비워 둔 칸의 초기값은 들어 있지 않다)
    plan: { prod: plan?.prod ?? {}, sales: plan?.sales ?? {} },
  };
  return {
    report,
    checks: {
      statusStock: groups.reduce((n, g) => n + g.pipeline.d, 0),
      flowStock: at < 0 ? null : model.total.oh[at],
      mismatched,
      early,
    },
  };
}

/**
 * 발행한다: 발행본을 새 번호로 저장한다. 앞의 발행본은 지우지 않는다.
 * @param {object} report buildReport 의 report
 * @returns {Promise<{ok: boolean, copied: boolean, revision: number, code: string}>}
 *   ok = Modify 폴더에 저장했다. copied = R-Download 폴더에도 복사했다(화면에 나온다). code 는 실패했을 때의 오류 코드
 */
export async function saveReport(report) {
  const codeOf = (err) => `${err?.status ?? ""} ${err?.code ?? err?.message ?? ""}`.trim();
  const { month } = report;
  let revision = 0;
  let data;
  const write = async (base) => {
    await ensureFolder(base, SUBFOLDER);
    await ensureFolder(rootOf(base), yearOf(month));
    await writeJsonFile(`${folderOf(base, month)}/${fileName(month, revision)}`, data);
  };
  try {
    revision = await nextRevision(month);
    data = { ...report, revision };
    await write(SHAREPOINT.folders.modify);
  } catch (err) {
    return { ok: false, copied: false, revision, code: codeOf(err) };
  }
  try {
    await write(SHAREPOINT.folders.readDownload);
  } catch (err) {
    return { ok: true, copied: false, revision, code: codeOf(err) };
  } finally {
    published = undefined; // 다음에 다시 읽는다
  }
  return { ok: true, copied: true, revision, code: "" };
}
