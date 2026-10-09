/**
 * バッファ（隠しエンティティ `ipipe:buffer_carrier`）の管理。
 *
 * Bedrock のカスタムブロックはインベントリを持てない（`minecraft:inventory` は
 * ブロックコンポーネントとして存在しない）ため、仕様書がフィルターパイプ用に
 * 定めていた「隠しエンティティにバッファを持たせる」方式を 3 ブロックすべてに
 * 広げている。エンティティ側に持たせることで:
 *   - Container API がそのまま使えるので、エンチャント・耐久値は自然に保持される
 *   - `minecraft:interact` を持たないのでプレイヤーは UI を開けない
 * という仕様書の狙いはそのまま満たせる。
 *
 * 通常パイプ・分岐パイプの「プレイヤーが手で出し入れできる」要件は、
 * ブロックの右クリック（pipes.js）で 1 個ずつ出し入れする形で実装している。
 *
 * バッファエンティティは、そのパイプ固有の状態の置き場も兼ねている:
 *   ipipe:face    number  ラウンドロビンで前回使った面のインデックス
 *   ipipe:in      number  「入口」として使った面のビットマスク（逆流防止）
 *   ipipe:out     number  「出口」として使った面のビットマスク（逆流防止）
 *   ipipe:filter  string  フィルターパイプのホワイトリスト（typeId の JSON 配列）
 */

import { world } from "@minecraft/server";
import { CARRIER, centerOf, entityContainer, FACES } from "./util.js";

const FACE_PROP = "ipipe:face";
const FILTER_PROP = "ipipe:filter";

/** フィルター欄の枠数（仕様どおり 3）。 */
export const FILTER_SLOTS = 3;

/** ブロック座標の中心に隠しエンティティを 1 体出す。 */
export function spawnCarrier(dimension, location) {
  return dimension.spawnEntity(CARRIER, centerOf(location));
}

/** レジストリのエントリからバッファエンティティを引く。未ロードなら undefined。 */
export function carrierOf(entry) {
  if (!entry || !entry.carrierId) return undefined;
  try {
    return world.getEntity(entry.carrierId);
  } catch {
    return undefined;
  }
}

/** バッファ本体（サイズ 1 のコンテナ）。 */
export function bufferContainer(carrier) {
  return entityContainer(carrier);
}

/** バッファの中身を全部その場に落とす（破壊・爆発時）。 */
export function dropBuffer(dimension, location, carrier) {
  const container = bufferContainer(carrier);
  if (!container) return 0;
  const at = centerOf(location);
  let dropped = 0;
  for (let i = 0; i < container.size; i += 1) {
    const item = container.getItem(i);
    if (!item) continue;
    try {
      dimension.spawnItem(item, at);
      dropped += 1;
    } catch {
      /* 未ロード等でドロップできない場合は諦める */
    }
    container.setItem(i, undefined);
  }
  return dropped;
}

/** バッファエンティティを消す。既に居なければ何もしない（冪等）。 */
export function removeCarrier(carrier) {
  if (!carrier) return;
  try {
    carrier.remove();
  } catch {
    /* 既に消えている */
  }
}

// ---- ラウンドロビンの記憶 ---------------------------------------------------

export function lastFaceIndex(carrier) {
  const value = carrier?.getDynamicProperty(FACE_PROP);
  if (typeof value !== "number" || !Number.isFinite(value)) return FACES.length - 1;
  return ((Math.trunc(value) % FACES.length) + FACES.length) % FACES.length;
}

export function setLastFaceIndex(carrier, indexValue) {
  carrier?.setDynamicProperty(FACE_PROP, indexValue);
}

// ---- 入口／出口の記憶（逆流防止） -------------------------------------------
//
// パイプは向きを持たないので、素直に実装すると「たった今 B へ渡したアイテムを
// 次のサイクルで B から吸い戻す」動きになり、チェスト A → パイプ → チェスト B が
// 一方向に流れない。そこで面ごとに役割を覚えておく:
//   押し出しに成功した面 = 出口 → 以後その面からは吸い出さない
//   吸い出しに成功した面 = 入口 → 以後その面へは押し出さない
// 役割は上書きできる（同じ面で逆向きに成功したら入れ替わる）し、
// その面の隣がコンテナでなくなったら忘れる（配置換えへの追従）。

const IN_PROP = "ipipe:in";
const OUT_PROP = "ipipe:out";

function readMask(carrier, prop) {
  const value = carrier?.getDynamicProperty(prop);
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.trunc(value) & 0b111111;
}

function writeMask(carrier, prop, mask) {
  if (!carrier) return;
  if (mask === 0) carrier.setDynamicProperty(prop, undefined);
  else carrier.setDynamicProperty(prop, mask);
}

export function inMask(carrier) {
  return readMask(carrier, IN_PROP);
}

export function outMask(carrier) {
  return readMask(carrier, OUT_PROP);
}

export function setInMask(carrier, mask) {
  writeMask(carrier, IN_PROP, mask);
}

export function setOutMask(carrier, mask) {
  writeMask(carrier, OUT_PROP, mask);
}

/** その面を「入口」として記録する（同時に出口フラグは落とす）。 */
export function markInput(carrier, faceIndex) {
  const bit = 1 << faceIndex;
  setInMask(carrier, inMask(carrier) | bit);
  setOutMask(carrier, outMask(carrier) & ~bit);
}

/** その面を「出口」として記録する（同時に入口フラグは落とす）。 */
export function markOutput(carrier, faceIndex) {
  const bit = 1 << faceIndex;
  setOutMask(carrier, outMask(carrier) | bit);
  setInMask(carrier, inMask(carrier) & ~bit);
}

/** その面の役割を忘れる（隣がコンテナでなくなったとき）。 */
export function forgetFace(carrier, faceIndex) {
  const bit = 1 << faceIndex;
  const nextIn = inMask(carrier) & ~bit;
  const nextOut = outMask(carrier) & ~bit;
  if (nextIn !== inMask(carrier)) setInMask(carrier, nextIn);
  if (nextOut !== outMask(carrier)) setOutMask(carrier, nextOut);
}

// ---- フィルター欄 -----------------------------------------------------------

/** ホワイトリスト（typeId の配列）。未設定なら空配列＝全許可。 */
export function getFilter(carrier) {
  const raw = carrier?.getDynamicProperty(FILTER_PROP);
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v) => typeof v === "string").slice(0, FILTER_SLOTS);
  } catch {
    return [];
  }
}

export function setFilter(carrier, list) {
  if (!carrier) return;
  const trimmed = list.filter((v) => typeof v === "string").slice(0, FILTER_SLOTS);
  if (trimmed.length === 0) carrier.setDynamicProperty(FILTER_PROP, undefined);
  else carrier.setDynamicProperty(FILTER_PROP, JSON.stringify(trimmed));
}

// ---- 一致側の出口 -----------------------------------------------------------
//
// 既定は「自動」＝ 一致した物はコンテナ側（隣のチェストや搬入パイプ）へ、
// 一致しない物はパイプ側へ。フォームから面を指定した場合はそちらを優先する。

const MATCH_FACE_PROP = "ipipe:matchface";

/** 自動を表す値。 */
export const MATCH_FACE_AUTO = -1;

/** 一致側の出口。-1 なら自動、0〜5 は FACES のインデックス。 */
export function getMatchFace(carrier) {
  const value = carrier?.getDynamicProperty(MATCH_FACE_PROP);
  if (typeof value !== "number" || !Number.isFinite(value)) return MATCH_FACE_AUTO;
  const index = Math.trunc(value);
  if (index < 0 || index >= FACES.length) return MATCH_FACE_AUTO;
  return index;
}

export function setMatchFace(carrier, index) {
  if (!carrier) return;
  if (index === MATCH_FACE_AUTO) carrier.setDynamicProperty(MATCH_FACE_PROP, undefined);
  else carrier.setDynamicProperty(MATCH_FACE_PROP, index);
}

/** 自動 → 上 → 下 → … → 西 → 自動 と 1 つ進める。 */
export function cycleMatchFace(carrier) {
  const next = getMatchFace(carrier) + 1;
  const value = next >= FACES.length ? MATCH_FACE_AUTO : next;
  setMatchFace(carrier, value);
  return value;
}

/**
 * 登録済みなら解除、未登録なら追加する。
 * @returns "added" | "removed" | "full"
 */
export function toggleFilter(carrier, typeId) {
  const list = getFilter(carrier);
  const at = list.indexOf(typeId);
  if (at >= 0) {
    list.splice(at, 1);
    setFilter(carrier, list);
    return "removed";
  }
  if (list.length >= FILTER_SLOTS) return "full";
  list.push(typeId);
  setFilter(carrier, list);
  return "added";
}
