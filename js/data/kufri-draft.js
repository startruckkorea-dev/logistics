// KUFRI 계획의 내 초안 — 저장하지 않은 계획 입력을 이 브라우저에 임시로 보관한다(화면을 다시 열면 이어서 작업한다).
//   보관하는 것: 저장 대기 칸(patch)과 그 칸의 고치기 전 값(base), 마지막으로 KUFRI Save 한 버전의 이름.
//   로그인한 계정 · 환경마다 따로 둔다. 다른 PC · 다른 브라우저에는 없고, 브라우저의 데이터를 지우면 사라진다.
//   기록(증적)이 아니다 — 계획은 "저장"이나 KUFRI Save 를 해야 SharePoint 에 남는다. 토큰 같은 비밀값은 넣지 않는다.
// 저장소를 쓸 수 없는 환경(차단, 시크릿 창의 제한)에서는 보관하지 않고 그대로 동작한다.
import { ENV_NAME } from "../lib/config.js";
import { state } from "../app/state.js";
import { PLAN_SIDES, MAX_PLAN } from "../domain/kufri-plan.js";

const FORMAT = 1;
const keyOf = () => {
  const id = state.account?.homeAccountId || state.account?.username;
  return id ? `kufri.draft.${ENV_NAME}.${id}` : null;
};

const isObject = (value) => value != null && typeof value === "object" && !Array.isArray(value);
const isValue = (value) => value === null || (Number.isInteger(value) && value >= 0 && value <= MAX_PLAN);
// 변경분의 모양: 모델 행 key → 월 → 값(null = 미입력)
const isPatch = (patch) =>
  isObject(patch) && Object.values(patch).every((row) => isObject(row) && Object.entries(row).every(([month, value]) => /^\d{4}-\d{2}$/.test(month) && isValue(value)));
const isSides = (value) => isObject(value) && PLAN_SIDES.every((side) => isPatch(value[side]));

/**
 * 보관해 둔 초안.
 * @returns {null|{savedAt: string, patch: {prod: object, sales: object}, base: {prod: object, sales: object}, cur: object|null}}
 *   없거나, 형식이 다르거나(프로그램이 바뀌었다), 읽을 수 없으면 null
 */
export function readDraft() {
  try {
    const key = keyOf();
    const raw = key && window.localStorage.getItem(key);
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (!isObject(draft) || draft.format !== FORMAT || !isSides(draft.patch) || !isSides(draft.base)) return null;
    return { savedAt: typeof draft.savedAt === "string" ? draft.savedAt : "", patch: draft.patch, base: draft.base, cur: isObject(draft.cur) ? draft.cur : null };
  } catch {
    return null;
  }
}

/**
 * 초안을 보관한다. 저장 대기도 없고 버전 이름도 없으면 지운다.
 * @param {{patch: object, base: object, cur: object|null}} draft
 * @returns {string} 보관한 시각(ISO). 보관하지 못했거나 지웠으면 빈 글
 */
export function writeDraft({ patch, base, cur }) {
  try {
    const key = keyOf();
    if (!key) return "";
    const empty = PLAN_SIDES.every((side) => !Object.keys(patch[side]).length);
    if (empty && !cur) {
      window.localStorage.removeItem(key);
      return "";
    }
    const savedAt = new Date().toISOString();
    window.localStorage.setItem(key, JSON.stringify({ format: FORMAT, savedAt, patch, base, cur: cur ?? null }));
    return empty ? "" : savedAt;
  } catch {
    return "";
  }
}

/**
 * 다른 탭이 초안을 바꾸면 알려 준다(같은 탭에서 쓴 것은 알리지 않는다).
 * @param {() => void} callback
 */
export function watchDraft(callback) {
  window.addEventListener("storage", (event) => {
    if (event.storageArea === window.localStorage && event.key != null && event.key === keyOf()) callback();
  });
}
