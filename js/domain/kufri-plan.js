// KUFRI 계획 값(사람이 넣는 Production · Sales 수량)의 규칙 — 화면·저장과 무관한 순수 함수.
// 계획 값의 모양: 모델 행 key → 월("YYYY-MM") → 수량. 칸이 없으면 미입력이다(Production 은 0, Sales 는 초기값으로 계산한다).
// 변경분(patch)도 같은 모양이고, 값이 null 이면 그 칸을 지운다(미입력으로 되돌린다).
import { firstPlanMonth } from "./kufri.js";

/** 계획의 두 쪽: prod = 생산 쪽(Production 계획), sales = 판매 쪽(Sales 계획). 파일도 쪽마다 하나다 */
export const PLAN_SIDES = ["prod", "sales"];
/** 한 칸에 넣을 수 있는 가장 큰 수량 */
export const MAX_PLAN = 9999;

const isMonth = (text) => /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
const isQuantity = (value) => Number.isInteger(value) && value >= 0 && value <= MAX_PLAN;
const isObject = (value) => value != null && typeof value === "object" && !Array.isArray(value);

/** 그 쪽의 계획을 입력할 수 있는 첫 달: Production 은 당월의 다다음 달, Sales 는 당월 */
export const editableFrom = (side, current) => (side === "prod" ? firstPlanMonth(current) : current);

/**
 * 입력한 글을 계획 값으로 바꾼다.
 * @returns {{value: number|null}|{error: "number"}} 빈 글이면 value 가 null(미입력)
 */
export function parsePlanValue(raw) {
  const text = String(raw ?? "").trim().replace(/,/g, "");
  if (!text) return { value: null };
  const value = Number(text);
  return /^\d+$/.test(text) && isQuantity(value) ? { value } : { error: "number" };
}

/**
 * 파일에서 읽은 계획 값이 모양에 맞는지 본다.
 * @returns {Record<string, Record<string, number>>|null} 맞지 않으면 null. 값이 없으면(null · undefined) 빈 객체
 */
export function checkCells(cells) {
  if (cells == null) return {};
  if (!isObject(cells)) return null;
  for (const row of Object.values(cells)) {
    if (!isObject(row)) return null;
    for (const [month, value] of Object.entries(row)) if (!isMonth(month) || !isQuantity(value)) return null;
  }
  return cells;
}

/** 칸의 값. 없으면 null */
export const cellOf = (cells, key, month) => cells?.[key]?.[month] ?? null;

/**
 * 계획 값에 변경분을 얹은 새 객체를 돌려준다(원래 객체는 그대로). 칸이 하나도 남지 않은 모델 행은 뺀다.
 * @param {Record<string, Record<string, number>>} cells
 * @param {Record<string, Record<string, number|null>>} patch
 */
export function applyCells(cells, patch) {
  const out = { ...cells };
  for (const [key, row] of Object.entries(patch ?? {})) {
    const next = { ...(out[key] ?? {}) };
    for (const [month, value] of Object.entries(row)) {
      if (value == null) delete next[month];
      else next[month] = value;
    }
    if (Object.keys(next).length) out[key] = next;
    else delete out[key];
  }
  return out;
}

/** 변경분의 칸 수 */
export const countCells = (patch) => Object.values(patch ?? {}).reduce((n, row) => n + Object.keys(row).length, 0);

/**
 * 내가 고친 칸 중 그사이 다른 사람도 고친 칸.
 * 겹쳤다 = 최신 값이 내가 고치기 시작할 때의 값(base)과 다르고, 내 값과도 다르다.
 * @param {Record<string, Record<string, number|null>>} patch 내 변경분
 * @param {Record<string, Record<string, number|null>>} base 변경분의 칸마다, 고치기 시작할 때의 값(없던 칸은 null)
 * @param {Record<string, Record<string, number>>} latest 최신 계획 값
 * @returns {Array<{key: string, month: string, mine: number|null, theirs: number|null}>}
 */
export function overlappedCells(patch, base, latest) {
  const out = [];
  for (const [key, row] of Object.entries(patch ?? {})) {
    for (const [month, mine] of Object.entries(row)) {
      const theirs = cellOf(latest, key, month);
      const before = base?.[key]?.[month] ?? null;
      if (theirs !== before && theirs !== (mine ?? null)) out.push({ key, month, mine: mine ?? null, theirs });
    }
  }
  return out;
}

/** 변경분에서 고른 칸을 뺀 새 변경분 */
export function withoutCells(patch, cells) {
  const drop = new Set(cells.map((cell) => `${cell.key}\n${cell.month}`));
  const out = {};
  for (const [key, row] of Object.entries(patch ?? {})) {
    for (const [month, value] of Object.entries(row)) {
      if (!drop.has(`${key}\n${month}`)) (out[key] ??= {})[month] = value;
    }
  }
  return out;
}

/**
 * 엑셀에서 복사한 글(줄 = 행, 탭 = 열)을 칸의 격자로 바꾼다. 끝의 빈 줄은 뺀다.
 * @returns {string[][]}
 */
export function clipboardGrid(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.map((line) => line.split("\t").map((cell) => cell.trim()));
}

/**
 * 붙여넣을 격자를 계획 칸에 맞춘다. 격자의 왼쪽 위가 keys[0] × months[0] 이다.
 * @param {string[][]} grid clipboardGrid 의 결과
 * @param {string[]} keys 위에서 아래로, 채울 모델 행의 key
 * @param {string[]} months 왼쪽에서 오른쪽으로, 채울 달
 * @returns {{cells: Array<{key: string, month: string, value: number}>, skipped: {blank: number, outside: number, invalid: number}}}
 *   blank = 빈 칸(그 칸은 건드리지 않는다), outside = 채울 모델이나 달이 없는 칸, invalid = 0 ~ MAX_PLAN 의 정수가 아닌 칸
 */
export function pasteCells(grid, keys, months) {
  const cells = [];
  const skipped = { blank: 0, outside: 0, invalid: 0 };
  grid.forEach((line, r) =>
    line.forEach((raw, c) => {
      if (!raw) skipped.blank++;
      else if (r >= keys.length || c >= months.length) skipped.outside++;
      else {
        const parsed = parsePlanValue(raw);
        if (parsed.error || parsed.value == null) skipped.invalid++;
        else cells.push({ key: keys[r], month: months[c], value: parsed.value });
      }
    })
  );
  return { cells, skipped };
}

