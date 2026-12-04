// KUFRI 버전 — KUFRI Save 로 남기는 계획(작업본 · 정식본). 파일 하나가 버전 하나다.
//   파일: <이름>.kufri.json, Modify 폴더의 "KUFRI Version" 폴더에 쓰고 R-Download 폴더의 같은 이름 폴더에 복사한다
//   (KUFRI 대시보드가 R-Download 것을 읽는다). 목록(History)은 Modify 폴더를 읽는다.
//   내용: 그때의 계획 값(내 초안)과 그 값으로 계산한 월별 결과. 차량 한 대씩의 정보는 넣지 않는다.
// 가장 최근에 저장한 정식본의 계획 값이, 초안이 없는 사람이 처음 보는 계획이자 마감 발행이 쓰는 계획이다.
// 누가 · 언제 저장했는지는 SharePoint 의 수정한 사람 · 버전 기록에 남는다.
import { listFolder, ensureFolder, readJsonFile, writeJsonFile } from "../lib/sharepoint.js";
import { SHAREPOINT, ENV_NAME } from "../lib/config.js";
import { addMonths } from "../domain/dates.js";
import { SUM_KEYS } from "../domain/kufri.js";
import { checkCells } from "../domain/kufri-plan.js";
import { versionChecksum, versionSummary, isOfficialName } from "../domain/kufri-version.js";
import { LIMIT_KEYS } from "./kufri-report-store.js";

const SCHEMA_VERSION = 1;
const TYPE = "kufri-version";
const SUBFOLDER = "KUFRI Version";
const EXTENSION = ".kufri.json";
const folderOf = (base) => `${base}/${SUBFOLDER}`;
const pathOf = (base, name) => `${folderOf(base)}/${name}${EXTENSION}`;

/** 버전의 파일 이름(확장자 포함) */
export const versionFileName = (name) => `${name}${EXTENSION}`;
/** 버전을 쓰는 폴더(안내에 보여 준다). 앞의 것에 먼저 쓴다 */
export const versionFolders = () => [folderOf(SHAREPOINT.folders.modify), folderOf(SHAREPOINT.folders.readDownload)];

let listed; // 버전 목록
const loaded = new Map(); // "이름|수정 시각" → 읽은 버전

/**
 * 저장된 버전의 목록(최근에 저장한 것이 먼저). 폴더가 아직 없으면 빈 목록.
 * @param {{refresh?: boolean}} [options]
 * @returns {Promise<Array<{name: string, modifiedAt: string}>>} name 은 확장자를 뺀 이름
 */
export function listVersions(options = {}) {
  if (options.refresh) listed = undefined;
  listed ??= listFolder(folderOf(SHAREPOINT.folders.modify))
    .catch((err) => {
      if (err?.status === 404) return [];
      throw err;
    })
    .then((items) =>
      items
        .filter((item) => !item.folder && (item.name ?? "").toLowerCase().endsWith(EXTENSION))
        .map((item) => ({ name: item.name.slice(0, -EXTENSION.length), modifiedAt: item.lastModifiedDateTime ?? "" }))
        .sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : a.modifiedAt > b.modifiedAt ? -1 : a.name < b.name ? 1 : -1))
    )
    .catch((err) => {
      listed = undefined; // 실패한 결과는 남기지 않는다
      throw err;
    });
  return listed;
}

const isVersion = (data) =>
  Boolean(data) &&
  typeof data === "object" &&
  data.type === TYPE &&
  data.environment === ENV_NAME &&
  typeof data.baseDate === "string" &&
  Array.isArray(data.months) &&
  Array.isArray(data.groups) &&
  data.groups.every((g) => g && typeof g === "object" && g.result && SUM_KEYS.every((key) => Array.isArray(g.result[key]))) &&
  Boolean(data.plan) &&
  checkCells(data.plan.prod) != null &&
  checkCells(data.plan.sales) != null;

/**
 * 버전 하나를 읽는다.
 * @param {{name: string, modifiedAt?: string}} item listVersions 의 항목
 * @returns {Promise<{name: string, data: object|null, damaged: boolean, modifiedAt: string, modifiedBy: string}>}
 *   data = 파일이 없거나 모양 · 환경이 맞지 않으면 null. 모양은 buildVersion 의 결과와 같다.
 *   damaged = 저장한 뒤 계획 값이나 종류가 바뀌었다(체크섬 불일치)
 */
export function loadVersion(item) {
  const key = `${item.name}|${item.modifiedAt ?? ""}`;
  if (!loaded.has(key)) {
    const reading = readJsonFile(pathOf(SHAREPOINT.folders.modify, item.name))
      .then((file) => {
        const data = isVersion(file?.data) ? file.data : null;
        return {
          name: item.name,
          data,
          damaged: Boolean(data) && data.checksum !== versionChecksum(data),
          modifiedAt: file?.modifiedAt || item.modifiedAt || "",
          modifiedBy: file?.modifiedBy ?? "",
        };
      })
      .catch((err) => {
        loaded.delete(key);
        throw err;
      });
    loaded.set(key, reading);
  }
  return loaded.get(key);
}

/**
 * 가장 최근에 저장한 정식본. 읽을 수 없거나 체크섬이 맞지 않는 정식본은 건너뛴다.
 * @param {{refresh?: boolean}} [options]
 * @returns {Promise<null|{name: string, data: object, modifiedAt: string, modifiedBy: string, skipped: number}>}
 *   정식본이 없으면 null. skipped = 건너뛴(더 최근의) 정식본 수
 */
export async function loadLatestOfficial(options = {}) {
  let skipped = 0;
  for (const item of await listVersions(options)) {
    if (!isOfficialName(item.name)) continue;
    const version = await loadVersion(item);
    if (version.data?.kind === "official" && !version.damaged) return { ...version, skipped };
    skipped++;
  }
  return null;
}

/**
 * 버전의 내용을 만든다(저장하지 않는다).
 * @param {object} source
 * @param {object} source.model buildKufri 의 결과(source.plan 으로 계산한 것)
 * @param {{prod: object, sales: object}} source.plan 계획 값(모델 행 key → 월 → 수량)
 * @param {object} source.settings 기준값
 * @param {string} source.baseDate 계산한 기준일 "YYYY-MM-DD"
 * @param {string} source.name 확장자를 뺀 이름
 * @param {"working"|"official"} source.kind
 * @param {string} [source.note] 메모
 * @param {boolean} [source.auto] 되돌리기 전에 자동으로 보관한 것
 * @param {string} source.savedAt 저장한 시각(ISO)
 * @returns {object} 버전 파일의 내용. month = 실적이 끝나는 달(당월의 전달) — 발행본과 같은 자리라 같은 계산을 쓸 수 있다
 */
export function buildVersion({ model, plan, settings, baseDate, name, kind, note, auto, savedAt }) {
  const cells = { prod: plan?.prod ?? {}, sales: plan?.sales ?? {} };
  const version = {
    schemaVersion: SCHEMA_VERSION,
    type: TYPE,
    environment: ENV_NAME,
    name,
    kind,
    auto: Boolean(auto),
    note: note ?? "",
    savedAt,
    baseDate,
    month: addMonths(model.current, -1),
    limits: Object.fromEntries(LIMIT_KEYS.map((key) => [key, typeof settings[key] === "number" ? settings[key] : null])),
    months: model.months,
    current: model.current,
    planFrom: model.planFrom,
    summary: versionSummary(model.months, model.total, baseDate),
    groups: model.groups.map((group) => ({
      key: group.key,
      gen: group.gen,
      vehicle: group.vehicle,
      label: group.label,
      lead: group.lead,
      leadYear: group.leadYear,
      active: group.active,
      result: { ...Object.fromEntries(SUM_KEYS.map((key) => [key, group.result[key]])), open: group.result.open },
    })),
    plan: cells,
  };
  version.checksum = versionChecksum(version);
  return version;
}

/**
 * 버전을 저장한다. 같은 이름의 파일이 있으면 덮어쓴다(정식본을 덮어쓰지 않는지는 부르는 쪽이 목록으로 먼저 확인한다).
 * @param {object} version buildVersion 의 결과
 * @returns {Promise<{ok: boolean, copied: boolean, code: string}>}
 *   ok = Modify 폴더에 저장했다. copied = R-Download 폴더에도 복사했다. code 는 실패했을 때의 오류 코드
 */
export async function saveVersion(version) {
  const codeOf = (err) => `${err?.status ?? ""} ${err?.code ?? err?.message ?? ""}`.trim();
  const write = async (base) => {
    await ensureFolder(base, SUBFOLDER);
    await writeJsonFile(pathOf(base, version.name), version);
  };
  try {
    await write(SHAREPOINT.folders.modify);
  } catch (err) {
    return { ok: false, copied: false, code: codeOf(err) };
  } finally {
    listed = undefined; // 다음에 다시 읽는다
  }
  try {
    await write(SHAREPOINT.folders.readDownload);
  } catch (err) {
    return { ok: true, copied: false, code: codeOf(err) };
  }
  return { ok: true, copied: true, code: "" };
}
