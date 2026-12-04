// KUFRI 계획의 내 초안 — 내가 작업하는 계획 값을 이 브라우저에 보관한다(화면을 다시 열면 이어서 작업한다).
//   보관하는 것: 계획 값 전체(Production · Sales), 초안을 시작할 때의 정식본 이름, 마지막으로 KUFRI Save 한 버전의 이름.
//   로그인한 계정 · 환경마다 따로 둔다. 다른 PC · 다른 브라우저에는 없고, 브라우저의 데이터를 지우면 사라진다.
//   기록(증적)이 아니다 — 계획은 KUFRI Save 를 해야 SharePoint 에 남는다. 토큰 같은 비밀값은 넣지 않는다.
// 저장소를 쓸 수 없는 환경(차단, 시크릿 창의 제한)에서는 보관하지 않고 그대로 동작한다.
import { ENV_NAME } from "../lib/config.js";
import { state } from "../app/state.js";
import { PLAN_SIDES, checkCells } from "../domain/kufri-plan.js";

const FORMAT = 2;
const keyOf = () => {
  const id = state.account?.homeAccountId || state.account?.username;
  return id ? `kufri.draft.${ENV_NAME}.${id}` : null;
};

const isObject = (value) => value != null && typeof value === "object" && !Array.isArray(value);

/**
 * 보관해 둔 초안.
 * @returns {null|{savedAt: string, plan: {prod: object, sales: object}, from: string, cur: object|null}}
 *   plan = 쪽 → 모델 행 key → 월 → 수량. from = 초안을 시작할 때 화면에 있던 정식본의 이름(없었으면 빈 글).
 *   없거나, 형식이 다르거나(프로그램이 바뀌었다), 읽을 수 없으면 null
 */
export function readDraft() {
  try {
    const key = keyOf();
    const raw = key && window.localStorage.getItem(key);
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (!isObject(draft) || draft.format !== FORMAT || !isObject(draft.plan)) return null;
    const plan = {};
    for (const side of PLAN_SIDES) {
      plan[side] = checkCells(draft.plan[side]);
      if (!plan[side]) return null;
    }
    return {
      savedAt: typeof draft.savedAt === "string" ? draft.savedAt : "",
      plan,
      from: typeof draft.from === "string" ? draft.from : "",
      cur: isObject(draft.cur) ? draft.cur : null,
    };
  } catch {
    return null;
  }
}

/**
 * 초안을 보관한다. 초안이 없으면(null) 보관해 둔 것을 지운다.
 * @param {null|{plan: {prod: object, sales: object}, from: string, cur: object|null}} draft
 * @returns {string} 보관한 시각(ISO). 보관하지 못했거나 지웠으면 빈 글
 */
export function writeDraft(draft) {
  try {
    const key = keyOf();
    if (!key) return "";
    if (!draft) {
      window.localStorage.removeItem(key);
      return "";
    }
    const savedAt = new Date().toISOString();
    window.localStorage.setItem(key, JSON.stringify({ format: FORMAT, savedAt, plan: draft.plan, from: draft.from ?? "", cur: draft.cur ?? null }));
    return savedAt;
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
