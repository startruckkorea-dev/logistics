// KUFRI 버전(KUFRI Save 로 남기는 계획)의 규칙 — 화면·저장과 무관한 순수 함수.
//   작업본  KUFRI_<YYYY-MM-DD>_v<NN>          날짜 = 저장한 날, 번호는 같은 날 01 부터
//   정식본  KUFRI_<YYYY-MM>_official(-r<N>)   그 달의 첫 정식본은 접미사 없음, 다음부터 -r2, -r3
// 이름은 자동으로 만들어 주는 기본값이고 담당자가 고칠 수 있다. 같은 이름의 작업본은 덮어쓰고, 정식본은 덮어쓰지 못한다.

/** 버전의 종류 */
export const VERSION_KINDS = ["working", "official"];

const WORKING = /^KUFRI_(\d{4}-\d{2}-\d{2})_v(\d+)$/;
const OFFICIAL = /^KUFRI_(\d{4}-\d{2})_official(?:-r(\d+))?$/;
// 파일 이름에 쓸 수 없는 글자(Windows · SharePoint)
const FORBIDDEN = /[\\/:*?"<>|#%]/;
const MAX_NAME = 80;

/** 정식본 이름의 모양인지 */
export const isOfficialName = (name) => OFFICIAL.test(name);

/**
 * 다음 작업본 이름: 같은 날의 가장 큰 번호 + 1.
 * @param {string[]} names 이미 있는 버전 이름
 * @param {string} date 저장하는 날 "YYYY-MM-DD"
 */
export function nextWorkingName(names, date) {
  let last = 0;
  for (const name of names) {
    const found = WORKING.exec(name);
    if (found && found[1] === date) last = Math.max(last, Number(found[2]));
  }
  return `KUFRI_${date}_v${String(last + 1).padStart(2, "0")}`;
}

/**
 * 다음 정식본 이름: 그 달에 정식본이 없으면 접미사 없이, 있으면 -r<가장 큰 번호 + 1>.
 * @param {string[]} names 이미 있는 버전 이름
 * @param {string} month 저장하는 달 "YYYY-MM"
 */
export function nextOfficialName(names, month) {
  let last = 0;
  for (const name of names) {
    const found = OFFICIAL.exec(name);
    if (found && found[1] === month) last = Math.max(last, Number(found[2] ?? 1));
  }
  return last ? `KUFRI_${month}_official-r${last + 1}` : `KUFRI_${month}_official`;
}

/**
 * 저장하려는 이름을 검사한다.
 * @param {string} name 확장자를 뺀 이름
 * @param {"working"|"official"} kind
 * @param {Array<{name: string, kind?: string}>} existing 이미 있는 버전(kind 를 모르면 이름의 모양으로 본다)
 * @returns {{ok: boolean, error?: "empty"|"chars"|"long"|"official-exists"|"official-name"|"working-name", overwrite: boolean}}
 *   official-exists = 같은 이름의 정식본이 있다(덮어쓸 수 없다), official-name = 정식본인데 이름이 정식본 모양이 아니다,
 *   working-name = 작업본인데 정식본 모양의 이름이다. overwrite = 같은 이름의 작업본을 덮어쓴다
 */
export function checkVersionName(name, kind, existing) {
  const fail = (error) => ({ ok: false, error, overwrite: false });
  if (!name) return fail("empty");
  if (FORBIDDEN.test(name) || name !== name.trim() || name.endsWith(".")) return fail("chars");
  if (name.length > MAX_NAME) return fail("long");
  const same = existing.find((item) => item.name.toLowerCase() === name.toLowerCase());
  if (same && (same.kind === "official" || isOfficialName(same.name))) return fail("official-exists");
  if (kind === "official" && !isOfficialName(name)) return fail("official-name");
  if (kind !== "official" && isOfficialName(name)) return fail("working-name");
  // 정식본은 같은 이름이 있으면 어떤 것이든 덮어쓰지 않는다
  if (same && kind === "official") return fail("official-exists");
  return { ok: true, overwrite: Boolean(same) };
}

/** 입력한 이름에서 끝의 확장자(.kufri.json · .json)와 앞뒤 빈칸을 뗀다 */
export const cleanVersionName = (text) => String(text ?? "").trim().replace(/(\.kufri)?\.json$/i, "").trim();

// 키 순서와 무관하게 같은 내용이면 같은 글이 되게 적는다
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * 버전의 체크섬(FNV-1a 32bit, 16진수 8자) — 종류 · 기준일 · 계획 값으로 만든다.
 * 저장한 뒤 파일의 계획 값이나 종류가 바뀌었는지 알아채는 데 쓴다(일부러 맞춰 고친 것은 가리지 못한다).
 * @param {{kind: string, baseDate: string, plan: {prod: object, sales: object}}} version
 */
export function versionChecksum({ kind, baseDate, plan }) {
  const text = canonical({ kind, baseDate, plan: { prod: plan?.prod ?? {}, sales: plan?.sales ?? {} } });
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * 버전의 요약: 기준일이 든 해의 생산 · 판매 합계와 연말 재고.
 * @param {string[]} months 표의 달
 * @param {{prod: number[], sales: number[], oh: number[]}} total 전체 합계의 월별 값
 * @param {string} baseDate "YYYY-MM-DD"
 * @returns {{year: string, prod: number, sales: number, ohEnd: number|null}} ohEnd = 그 해 12월 말 OH Stock(표에 없으면 null)
 */
export function versionSummary(months, total, baseDate) {
  const year = baseDate.slice(0, 4);
  let prod = 0;
  let sales = 0;
  months.forEach((month, i) => {
    if (!month.startsWith(year)) return;
    prod += total.prod[i] || 0;
    sales += total.sales[i] || 0;
  });
  const end = months.indexOf(`${year}-12`);
  return { year, prod, sales, ohEnd: end < 0 ? null : total.oh[end] || 0 };
}
