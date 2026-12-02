// KUFRI 계획 값 — 사람이 넣는 Production · Sales 수량. List 가 아니라 JSON 파일(Modify 폴더)에 둔다.
//   생산 쪽(prod)과 판매 쪽(sales)이 파일을 따로 쓴다(두 쪽이 동시에 저장해도 서로 덮지 않는다). 파일은 처음 저장할 때 만들어진다.
//   실시간 KUFRI 화면만 읽는다. 그 밖의 사람은 발행본(kufri-report-store.js)을 보므로 R-Download 폴더에 사본을 두지 않는다.
// 같은 파일을 두 사람이 고치면 칸 단위로 합친다: 저장이 거절되면(그사이 파일이 바뀌었다) 최신 내용을 다시 읽어
// 내가 고친 칸만 얹어 다시 쓴다. 두 사람이 같은 칸을 고쳤을 때만 쓰지 않고 그 칸들을 돌려준다(화면이 묻는다).
import { ENV_NAME, SHAREPOINT } from "../lib/config.js";
import { readJsonFile, writeJsonFile } from "../lib/sharepoint.js";
import { PLAN_SIDES, checkCells, applyCells, overlappedCells } from "../domain/kufri-plan.js";

const SCHEMA_VERSION = 1;
const RETRIES = 3;
const fileOf = (side) => (side === "prod" ? SHAREPOINT.kufriPlanFile : SHAREPOINT.kufriSalesFile);

/** 그 쪽의 계획 파일 이름(안내에 보여 준다) */
export const planFileName = (side) => fileOf(side).split("/").pop();

// 읽은 파일을 화면이 쓰는 모양으로
const stateOf = (file) => {
  const raw = file?.data;
  const isObject = raw != null && typeof raw === "object" && !Array.isArray(raw);
  const cells = isObject ? checkCells(raw.cells) : null;
  const wrongEnv = isObject && raw.environment !== ENV_NAME;
  const invalid = Boolean(file) && (!isObject || !cells);
  return {
    raw: isObject ? raw : null,
    cells: !file || invalid || wrongEnv ? {} : cells,
    etag: file?.etag ?? "",
    missing: !file,
    invalid,
    wrongEnv,
    modifiedAt: file?.modifiedAt ?? "",
    modifiedBy: file?.modifiedBy ?? "",
  };
};

let plan;

/**
 * 두 쪽의 계획 값을 읽는다.
 * @param {{refresh?: boolean}} [options]
 * @returns {Promise<{prod: object, sales: object}>} 쪽마다
 *   { cells, etag, missing, invalid, wrongEnv, modifiedAt, modifiedBy }.
 *   cells = 모델 행 key → 월 → 수량. missing = 파일이 아직 없다(계획 값이 없다), invalid = 모양이 맞지 않는다,
 *   wrongEnv = 파일의 environment 가 접속한 환경과 다르다 — 이 둘은 값을 읽지 않고(cells 가 비어 있다) 저장도 받지 않는다.
 *   저장하면 이 객체의 값이 바뀐다
 */
export function loadPlan(options = {}) {
  if (options.refresh) plan = undefined;
  plan ??= (async () => {
    const [prod, sales] = await Promise.all(PLAN_SIDES.map((side) => readJsonFile(fileOf(side))));
    return { prod: stateOf(prod), sales: stateOf(sales) };
  })().catch((err) => {
    plan = undefined; // 실패한 결과는 남기지 않는다
    throw err;
  });
  return plan;
}

/** 계산(buildKufri)에 넘기는 모양: { prod: cells, sales: cells } */
export const planCells = (states) => ({ prod: states.prod.cells, sales: states.sales.cells });

/**
 * 한 쪽의 변경분을 저장한다. 읽어 둔 내용에 변경분을 얹어 파일 전체를 쓴다.
 * 그사이 다른 사람이 저장했으면 최신 내용을 다시 읽어 그 위에 변경분을 얹는다. 같은 칸이 겹치면 쓰지 않고 돌려준다.
 * @param {"prod"|"sales"} side
 * @param {Record<string, Record<string, number|null>>} patch 변경분(null = 그 칸을 지운다)
 * @param {object} [options]
 * @param {Record<string, Record<string, number|null>>} [options.base] 변경분의 칸마다, 고치기 시작할 때의 값(겹침 판정에 쓴다)
 * @param {boolean} [options.mine] 겹친 칸도 내 값으로 쓴다
 * @returns {Promise<{ok: boolean, merged: boolean, overlaps: Array<{key, month, mine, theirs}>, code: string}>}
 *   merged = 다른 사람의 변경과 합쳐서 저장했다. overlaps = 겹쳐서 쓰지 않은 칸(이때 ok 는 false 이고 최신 내용을 읽어 둔 상태다).
 *   code: "unavailable" = 쓸 수 없는 파일이다(모양이 다르거나 환경이 다르다), 그 밖에는 Graph 의 오류
 */
export async function savePlan(side, patch, options = {}) {
  const states = await loadPlan();
  const current = states[side];
  const result = (ok, extra = {}) => ({ ok, merged: false, overlaps: [], code: "", ...extra });
  if (current.invalid || current.wrongEnv) return result(false, { code: "unavailable" });
  const path = fileOf(side);
  let merged = false;
  for (let attempt = 0; ; attempt++) {
    const cells = applyCells(current.cells, patch);
    const data = { ...(current.raw ?? {}), schemaVersion: SCHEMA_VERSION, environment: ENV_NAME, side, cells };
    try {
      // 파일이 아직 없으면 조건 없이 만든다
      const res = await writeJsonFile(path, data, current.etag || undefined);
      Object.assign(current, { raw: data, cells, missing: false, etag: res.etag, modifiedAt: res.modifiedAt, modifiedBy: res.modifiedBy });
      // 응답에 ETag 가 없으면 다음 저장을 위해 다시 읽는다
      if (!current.etag) Object.assign(current, stateOf(await readJsonFile(path)));
      return result(true, { merged });
    } catch (err) {
      const changed = err.status === 412 || err.status === 409;
      if (!changed || attempt >= RETRIES) return result(false, { code: `${err.status ?? ""} ${err.code ?? err.message ?? ""}`.trim() });
      // 그사이 다른 사람이 저장했다: 최신 내용을 읽어 그 위에 얹는다
      Object.assign(current, stateOf(await readJsonFile(path)));
      if (current.invalid || current.wrongEnv) return result(false, { code: "unavailable" });
      merged = true;
      const overlaps = options.mine ? [] : overlappedCells(patch, options.base, current.cells);
      if (overlaps.length) return result(false, { overlaps });
    }
  }
}
