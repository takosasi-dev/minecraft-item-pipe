/**
 * フィルターパイプの設定フォーム（素手で右クリックしたときに開く）。
 *
 * 登録は「アイテムを持って右クリック」で行う。ここは確認と解除のための画面。
 *
 * 注意点が 2 つある:
 *   1. 右クリックの処理中にフォームを出そうとすると `UserBusy` で即座に閉じられる。
 *      閉じられたらプレイヤーの手が空くまで少し待って開き直す必要がある。
 *   2. 開き直しを無条件にやると、右クリックを押しっぱなしのときに開閉を繰り返す。
 *      プレイヤーごとに 1 枚だけという鍵をかけて多重に開かないようにしている。
 */

import { system } from "@minecraft/server";
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui";
import {
  FILTER_SLOTS,
  MATCH_FACE_AUTO,
  cycleMatchFace,
  getFilter,
  getMatchFace,
  setFilter,
} from "./buffer.js";
import { FACES } from "./util.js";

/** 今フォームを開いている（or 開こうと待っている）プレイヤー。 */
const opening = new Set();

const BUSY_RETRY_TICKS = 6;
const BUSY_RETRY_LIMIT = 20;

function shortName(typeId) {
  const at = typeId.indexOf(":");
  return at >= 0 ? typeId.slice(at + 1) : typeId;
}

function actionBar(player, translate, ...withArgs) {
  try {
    player.onScreenDisplay.setActionBar({ translate, with: withArgs.map(String) });
  } catch {
    /* 表示できなくても支障はない */
  }
}

/** ボタンの並び。枠 0〜2 のうしろに 3 つ並ぶ。 */
const BUTTON_MATCH_FACE = FILTER_SLOTS;
const BUTTON_CLEAR = FILTER_SLOTS + 1;
const BUTTON_CLOSE = FILTER_SLOTS + 2;

/** 一致側の出口の表示名。自動のときは「自動（コンテナ側）」。 */
function matchFaceLabel(index) {
  if (index === MATCH_FACE_AUTO) return { translate: "ipipe.ui.filter.face_auto" };
  return { translate: `ipipe.ui.filter.face_${FACES[index]}` };
}

function buildForm(list, matchFace) {
  const form = new ActionFormData()
    .title({ translate: "ipipe.ui.filter.title" })
    .body({ translate: "ipipe.ui.filter.body" });

  for (let i = 0; i < FILTER_SLOTS; i += 1) {
    const entry = list[i];
    form.button(
      entry
        ? { translate: "ipipe.ui.filter.remove", with: [String(i + 1), shortName(entry)] }
        : { translate: "ipipe.ui.filter.slot_empty", with: [String(i + 1)] }
    );
  }
  form.button({
    translate: "ipipe.ui.filter.match_face",
    with: { rawtext: [matchFaceLabel(matchFace)] },
  });
  form.button({ translate: "ipipe.ui.filter.clear" });
  form.button({ translate: "ipipe.ui.filter.close" });
  return form;
}

/**
 * @returns true なら続けて開き直す（出口を切り替えたときだけ）
 */
function handleSelection(player, carrier, selection) {
  if (selection < FILTER_SLOTS) {
    const current = getFilter(carrier);
    if (selection >= current.length) {
      // 空き枠を押した。ここからは登録できないので、やり方だけ伝える。
      actionBar(player, "ipipe.msg.filter.howto");
      return false;
    }
    const removed = current.splice(selection, 1)[0];
    setFilter(carrier, current);
    actionBar(player, "ipipe.msg.filter.removed", shortName(removed));
    return false;
  }

  if (selection === BUTTON_MATCH_FACE) {
    // 自動 → 上 → 下 → … → 西 → 自動 と切り替えて、続けて選べるよう開き直す。
    cycleMatchFace(carrier);
    return true;
  }

  if (selection === BUTTON_CLEAR) {
    setFilter(carrier, []);
    actionBar(player, "ipipe.msg.filter.cleared");
  }
  // BUTTON_CLOSE は何もしない。
  return false;
}

export function openFilterForm(player, carrier, attempt = 0) {
  if (attempt === 0) {
    if (opening.has(player.id)) return;
    opening.add(player.id);
  }

  const form = buildForm(getFilter(carrier), getMatchFace(carrier));

  form
    .show(player)
    .then((response) => {
      // 右クリックの処理中は「取り込み中」で即座に閉じられる。手が空くまで待って開き直す。
      if (
        response.canceled &&
        response.cancelationReason === FormCancelationReason.UserBusy &&
        attempt < BUSY_RETRY_LIMIT
      ) {
        system.runTimeout(() => openFilterForm(player, carrier, attempt + 1), BUSY_RETRY_TICKS);
        return;
      }

      if (response.canceled || response.selection === undefined) {
        opening.delete(player.id);
        return;
      }
      const reopen = handleSelection(player, carrier, response.selection);
      if (!reopen) {
        opening.delete(player.id);
        return;
      }
      // 開き直すあいだも鍵は握ったままにする（attempt を 0 以外にすると再取得しない）。
      // 何度切り替えても UserBusy の再試行回数は使い切らないよう 1 で開き直す。
      system.runTimeout(() => openFilterForm(player, carrier, 1), 2);
    })
    .catch((e) => {
      opening.delete(player.id);
      console.error(`[ipipe] filter form failed: ${e}`);
    });
}

/** テスト用: 開いている状態をリセットする。 */
export function resetFormState() {
  opening.clear();
}
