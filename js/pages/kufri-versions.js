// KUFRI Save · History — 지금 화면의 계획(내 초안)을 이름을 붙여 버전으로 남기고, 남긴 버전을 보고, 내 초안으로 불러온다(되돌리기).
// 다른 사람의 계획은 버전 파일로만 받는다: Production 쪽만 · Sales 쪽만 골라 불러올 수 있다.
// 규칙은 domain/kufri-version.js, 파일은 data/kufri-version-store.js.
import { mk } from "../lib/dom.js";
import { ENV } from "../lib/config.js";
import { tx } from "../app/i18n.js";
import { openModal, closeModal, toast } from "../app/ui.js";
import { baseDate } from "../app/base-date.js";
import { num } from "../app/charts.js";
import { nextWorkingName, nextOfficialName, checkVersionName, cleanVersionName, isOfficialName, versionChecksum, versionSummary } from "../domain/kufri-version.js";
import { listVersions, loadVersion, buildVersion, saveVersion, versionFileName, versionFolders } from "../data/kufri-version-store.js";

// 한 번에 내용을 읽어 보여 주는 버전 수(목록이 길면 더 보기로 이어 읽는다)
const PAGE = 30;

/** 계획 값만으로 만든 표시(지금 계획이 마지막으로 남긴 버전과 같은지 가리는 데 쓴다) */
export const planSignature = (plan) => versionChecksum({ kind: "", baseDate: "", plan });

const NAME_ERROR = {
  empty: "파일명을 입력하세요.",
  chars: "파일명에 쓸 수 없는 글자가 있습니다.",
  long: "파일명이 너무 깁니다.",
  "official-exists": "같은 이름의 정식본이 있어 덮어쓸 수 없습니다.",
  "official-name": "정식본의 이름은 KUFRI_YYYY-MM_official 또는 뒤에 -r2, -r3 을 붙인 모양이어야 합니다.",
  "working-name": "정식본 모양의 이름은 작업본에 쓸 수 없습니다.",
};

const summaryText = (summary) =>
  summary
    ? `${summary.year} · ${tx("생산")} ${num(summary.prod)} · ${tx("판매")} ${num(summary.sales)} · ${tx("연말재고")} ${summary.ohEnd == null ? "—" : num(summary.ohEnd)}`
    : "";
// 저장 시각: 이 PC 의 시각으로 "YYYY-MM-DD HH:MM"
const timeText = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/**
 * KUFRI 화면이 넘겨 주는 것.
 * @typedef {object} VersionContext
 * @property {() => object} model 지금의 계산 결과(buildKufri)
 * @property {() => {prod: object, sales: object}} plan 지금 화면의 계획 값
 * @property {object} settings 기준값
 * @property {() => boolean} hasDraft 내 초안이 있는지(없으면 화면의 계획은 정식본 그대로다)
 * @property {() => null|{name: string, kind: string, signature: string}} cur 마지막으로 남기거나 불러온 버전
 * @property {(cur: object) => void} setCur
 * @property {(version: object, sides: string[]) => void} restore 버전의 계획 값을 고른 쪽만 내 초안으로 불러온다
 */

/** KUFRI Save 창 */
export async function openSave(ctx) {
  openModal("KUFRI Save", mk("p", { class: "muted" }, tx("저장된 버전을 확인하는 중...")), mk("button", { class: "btn", type: "button", onclick: closeModal }, tx("취소")));
  let existing;
  try {
    existing = await listVersions({ refresh: true });
  } catch (err) {
    console.error(err);
    openModal("KUFRI Save", mk("p", { class: "error" }, `${tx("저장된 버전을 확인하지 못했습니다.")} ${err.status ?? ""}`.trim()));
    return;
  }
  const names = existing.map((item) => item.name);
  const today = baseDate();
  const auto = (official) => (official ? nextOfficialName(names, today.slice(0, 7)) : nextWorkingName(names, today));
  const cur = ctx.cur();
  const reusable = cur && !isOfficialName(cur.name) && names.includes(cur.name) ? cur.name : "";

  const input = mk("input", { class: "kv-name", type: "text", value: auto(false), spellcheck: "false" });
  const note = mk("input", { class: "kv-note", type: "text", maxlength: "200", placeholder: tx("예: 11월 2주차 확정분 반영") });
  const official = mk("input", { type: "checkbox" });
  const status = mk("span", { class: "small" });
  const warn = mk("span", { class: "error small", hidden: true }, tx("— 저장 후에는 수정 · 덮어쓰기할 수 없습니다"));
  const confirm = mk("button", { class: "btn primary", type: "button" }, tx("저장"));
  let autoNamed = true; // 이름이 자동으로 만든 그대로인지
  let saving = false;

  const check = () => {
    const name = cleanVersionName(input.value);
    const kind = official.checked ? "official" : "working";
    const result = checkVersionName(name, kind, existing);
    confirm.disabled = saving || !result.ok;
    confirm.textContent = result.overwrite ? tx("덮어쓰기 저장") : tx("저장");
    if (!result.ok) {
      status.className = "error small";
      status.textContent = tx(NAME_ERROR[result.error]);
    } else if (result.overwrite) {
      const same = existing.find((item) => item.name.toLowerCase() === name.toLowerCase());
      status.className = "warn-text small";
      status.textContent = tx("같은 이름의 버전이 있습니다 ({t}) — 저장하면 덮어씁니다.", { t: timeText(same.modifiedAt) });
    } else {
      status.className = "muted small";
      status.textContent = autoNamed ? tx("자동 생성 이름") : tx("새 이름");
    }
    return { name, kind, result };
  };
  const setName = (name, isAuto) => {
    input.value = name;
    autoNamed = isAuto;
    check();
  };
  input.addEventListener("input", () => {
    autoNamed = false;
    check();
  });
  official.addEventListener("change", () => {
    warn.hidden = !official.checked;
    setName(auto(official.checked), true);
  });

  const save = async () => {
    const { name, kind, result } = check();
    if (!result.ok || saving) return;
    saving = true;
    confirm.disabled = true;
    confirm.textContent = tx("저장 중...");
    try {
      // 정식본은 덮어쓰지 않는다: 쓰기 직전에 목록을 다시 확인한다
      const latest = await listVersions({ refresh: true });
      const again = checkVersionName(name, kind, latest);
      if (!again.ok) {
        existing = latest;
        saving = false;
        check();
        return;
      }
      const plan = ctx.plan();
      const version = buildVersion({ model: ctx.model(), plan, settings: ctx.settings, baseDate: today, name, kind, note: note.value.trim(), savedAt: new Date().toISOString() });
      const saved = await saveVersion(version);
      if (!saved.ok) {
        toast(tx("버전을 저장하지 못했습니다"), saved.code);
        saving = false;
        check();
        return;
      }
      closeModal();
      ctx.setCur({ name, kind, signature: planSignature(plan) });
      const done = `${versionFileName(name)} ${again.overwrite ? tx("덮어쓰기 완료") : tx("저장 완료")}`;
      if (!saved.copied) toast(done, `${saved.code} · ${tx("R-Download 폴더에는 복사하지 못했습니다. KUFRI 대시보드에 나오게 하려면 같은 이름으로 다시 저장하세요.")}`);
      else toast(done, kind === "official" ? tx("정식본은 이후 수정할 수 없습니다.") : tx("History 에 추가했습니다."));
    } catch (err) {
      console.error(err);
      toast(tx("저장 실패"), `${err.status ?? ""} ${err.message ?? ""}`.trim());
      saving = false;
      check();
    }
  };
  confirm.addEventListener("click", save);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) save();
  });

  openModal(
    "KUFRI Save",
    [
      mk("div", { class: "kv-label" }, tx("파일명"), " ", mk("span", { class: "muted small" }, tx("(자동 생성 · 수정 가능 — 같은 이름이면 덮어쓰기)"))),
      mk("div", { class: "kv-line" }, input, mk("span", { class: "muted mono" }, ".kufri.json")),
      mk(
        "div",
        { class: "kv-line" },
        mk("button", { class: "btn sm", type: "button", onclick: () => setName(auto(official.checked), true) }, tx("자동 이름")),
        reusable ? mk("button", { class: "btn sm", type: "button", onclick: () => { official.checked = false; warn.hidden = true; setName(reusable, false); } }, tx("현재 파일명 ({f})", { f: reusable })) : null,
        status
      ),
      mk("div", { class: "kv-label" }, tx("메모 (선택)")),
      mk("div", { class: "kv-line" }, note),
      mk("label", { class: "kv-line" }, official, " ", tx("정식본으로 저장"), " ", warn),
      cur && isOfficialName(cur.name) ? mk("p", { class: "muted small" }, tx("지금 연 버전은 정식본({f})입니다. 저장하면 새 버전으로 남습니다.", { f: cur.name })) : null,
      mk("p", { class: "muted small" }, tx("지금 화면의 계획을 버전으로 남깁니다.")),
      mk("p", { class: "muted small" }, `${tx("저장 폴더")}(${ENV.label}): ${versionFolders().join(" → ")}`),
    ],
    [mk("button", { class: "btn", type: "button", onclick: closeModal }, tx("취소")), confirm]
  );
  check();
  input.focus();
  input.select();
}

// 버전 파일을 그대로 내려받는다
function download(version) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(version, null, 2)], { type: "application/json" }));
  const link = mk("a", { href: url, download: versionFileName(version.name) });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 되돌리기: 버전의 계획 값을 내 초안으로 불러온다. 쪽을 골라 불러올 수 있고, 남기지 않은 초안은 먼저 자동으로 보관한다
function openRestore(ctx, item) {
  const version = item.data;
  const SIDES = { both: ["prod", "sales"], prod: ["prod"], sales: ["sales"] };
  const select = mk(
    "select",
    null,
    mk("option", { value: "both" }, tx("Production · Sales 둘 다")),
    mk("option", { value: "prod" }, tx("Production 만")),
    mk("option", { value: "sales" }, tx("Sales 만"))
  );
  const confirm = mk("button", { class: "btn primary", type: "button" }, tx("버전 되돌리기"));
  const cur = ctx.cur();
  // 내 초안이 버전으로 남아 있지 않으면 불러오기 전에 자동으로 보관한다
  const unsaved = ctx.hasDraft() && !(cur && cur.signature === planSignature(ctx.plan()));
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    try {
      if (unsaved) {
        const names = (await listVersions({ refresh: true })).map((entry) => entry.name);
        const kept = buildVersion({ model: ctx.model(), plan: ctx.plan(), settings: ctx.settings, baseDate: baseDate(), name: nextWorkingName(names, baseDate()), kind: "working", auto: true, savedAt: new Date().toISOString() });
        const saved = await saveVersion(kept);
        if (!saved.ok) {
          toast(tx("지금 계획을 보관하지 못해 되돌리지 않았습니다"), saved.code);
          confirm.disabled = false;
          return;
        }
      }
      closeModal();
      ctx.restore(version, SIDES[select.value]);
      toast(tx("{f} 을 불러왔습니다", { f: version.name }), select.value === "both" ? "" : tx(select.value === "prod" ? "Production 만" : "Sales 만"));
    } catch (err) {
      console.error(err);
      toast(tx("저장 실패"), `${err.status ?? ""} ${err.message ?? ""}`.trim());
      confirm.disabled = false;
    }
  });
  openModal(
    tx("버전 되돌리기"),
    [
      mk("p", null, tx("{f} 의 계획 값을 내 초안으로 불러옵니다. 버전 파일은 바뀌지 않습니다.", { f: version.name })),
      mk("p", null, mk("label", null, tx("불러올 쪽"), " ", select)),
      mk("p", { class: "muted small" }, tx("한쪽만 고르면 다른 쪽은 지금 내 초안의 값을 그대로 둡니다.")),
      item.damaged ? mk("div", { class: "callout warn" }, tx("이 버전은 저장한 뒤 내용이 바뀌었습니다(체크섬 불일치).")) : null,
      mk("p", { class: "muted small" }, unsaved ? tx("지금 내 초안은 버전으로 남아 있지 않아, 불러오기 전에 작업본으로 자동 보관합니다.") : tx("지금 화면의 계획은 버전으로 남아 있어 따로 보관하지 않습니다.")),
    ],
    [mk("button", { class: "btn", type: "button", onclick: closeModal }, tx("취소")), confirm]
  );
}

/** History 창 */
export async function openHistory(ctx) {
  const close = mk("button", { class: "btn", type: "button", onclick: closeModal }, tx("닫기"));
  openModal("History", mk("p", { class: "muted" }, tx("저장된 버전을 불러오는 중...")), close);
  let list;
  const details = [];
  const readMore = async () => {
    const next = list.slice(details.length, details.length + PAGE);
    // 읽지 못한 파일이 있어도 나머지는 보여 준다
    details.push(...(await Promise.all(next.map((item) => loadVersion(item).catch(() => ({ name: item.name, data: null, damaged: false, modifiedAt: item.modifiedAt, modifiedBy: "", failed: true }))))));
  };
  try {
    list = await listVersions({ refresh: true });
    await readMore();
  } catch (err) {
    console.error(err);
    openModal("History", mk("p", { class: "error" }, `${tx("저장된 버전을 불러오지 못했습니다.")} ${err.status ?? ""}`.trim()), close);
    return;
  }

  const badge = (kind, label) => mk("span", { class: `kv-badge ${kind}` }, label);
  const tag = (cls, label) => mk("span", { class: `kv-tag ${cls}` }, label);
  const draw = () => {
    const model = ctx.model();
    const cur = ctx.cur();
    const names = list.map((item) => item.name);
    // 지금 계획이 마지막으로 남긴 버전 그대로인지
    const unchanged = cur && names.includes(cur.name) && cur.signature === planSignature(ctx.plan());
    const currentRow = mk(
      "tr",
      { class: "kv-cur" },
      mk("td", null, badge("cur", tx("현재"))),
      mk(
        "td",
        null,
        unchanged ? cur.name : mk("span", { class: "muted" }, tx("저장 안 됨 → {f}", { f: nextWorkingName(names, baseDate()) }))
      ),
      mk("td", null, ""),
      mk("td", null, ""),
      mk("td", { class: "mono" }, baseDate()),
      mk("td", null, summaryText(versionSummary(model.months, model.total, baseDate()))),
      mk("td", { class: "kv-acts" }, mk("button", { class: "btn sm primary", type: "button", onclick: () => openSave(ctx) }, "KUFRI Save"))
    );
    const rows = details.map((item) => {
      const data = item.data;
      const official = data ? data.kind === "official" : isOfficialName(item.name);
      return mk(
        "tr",
        null,
        mk("td", null, official ? badge("off", tx("정식")) : badge("work", tx("작업본"))),
        mk(
          "td",
          null,
          mk("span", { class: "kv-fn" }, item.name),
          official ? tag("lock", tx("잠김")) : null,
          data?.auto ? tag("auto", tx("자동 보관")) : null,
          item.damaged ? tag("bad", tx("체크섬 불일치")) : null,
          !data ? tag("bad", item.failed ? tx("읽지 못함") : tx("형식이 맞지 않음")) : null,
          data?.note ? mk("div", { class: "muted small" }, data.note) : null
        ),
        mk("td", { class: "mono" }, timeText(item.modifiedAt)),
        mk("td", null, item.modifiedBy),
        mk("td", { class: "mono" }, data?.baseDate ?? ""),
        mk("td", null, summaryText(data?.summary)),
        mk(
          "td",
          { class: "kv-acts" },
          data ? mk("button", { class: "btn sm", type: "button", onclick: () => openRestore(ctx, item) }, tx("버전 되돌리기")) : null,
          data ? mk("button", { class: "btn sm", type: "button", onclick: () => download(data) }, tx("내보내기")) : null
        )
      );
    });
    const more =
      details.length < list.length
        ? mk(
            "button",
            {
              class: "btn sm",
              type: "button",
              onclick: async (event) => {
                event.target.disabled = true;
                try {
                  await readMore();
                } catch (err) {
                  console.error(err);
                  toast(tx("저장된 버전을 불러오지 못했습니다."), `${err.status ?? ""}`);
                }
                draw();
              },
            },
            tx("이전 버전 더 보기 ({n})", { n: num(list.length - details.length) })
          )
        : null;
    openModal(
      "History",
      [
        mk("p", { class: "callout" }, tx("KUFRI Save 는 지금 화면의 계획을 버전 파일로 남깁니다. '버전 되돌리기'는 버전의 계획 값을 내 초안으로 불러옵니다. 가장 최근 정식본이 마감 발행에 쓰는 계획입니다.")),
        mk(
          "div",
          { class: "tbl-wrap" },
          mk(
            "table",
            { class: "tbl compact kv-tbl" },
            mk("thead", null, mk("tr", null, mk("th", null, tx("구분")), mk("th", null, tx("파일명")), mk("th", null, tx("저장 시각")), mk("th", null, tx("저장한 사람")), mk("th", null, tx("기준일")), mk("th", null, tx("요약 (기준일 연도)")), mk("th", null, ""))),
            mk("tbody", null, currentRow, rows)
          )
        ),
        !list.length ? mk("p", { class: "muted" }, tx("아직 저장된 버전이 없습니다. KUFRI Save 로 첫 버전을 만드세요.")) : null,
        more,
        mk("p", { class: "muted small" }, tx("파일명 규칙 · 작업본 KUFRI_YYYY-MM-DD_vNN.kufri.json (같은 날 01부터 증가) · 정식본 KUFRI_YYYY-MM_official.kufri.json, 같은 달 추가분 -r2, -r3 · 날짜가 앞에 있어 이름순 = 시간순")),
      ],
      close
    );
  };
  draw();
}
