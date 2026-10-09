/**
 * パイプ座標レジストリ（ワールド動的プロパティに永続化）
 *
 * キー体系:
 *   ipipe:p|<dim>|<x>|<y>|<z>  → string  "<ブロックのtypeId>|<バッファエンティティのid>"
 *
 * 仕様書は「全パイプの座標を 1 つの JSON 文字列で持つ」案だったが、
 * ワールド動的プロパティは 1 プロパティあたりの文字列長に上限があり、
 * パイプが増えるほど 1 キーに集中させるのは危険なので、
 * 仕様書が代替案として挙げていた「複数キーに分割する」方を採っている。
 * 1 パイプ = 1 プロパティなので、書き込みも設置・破壊のときだけで済む。
 *
 * 実際の巡回はメモリ上の Map で行い、動的プロパティは永続層としてのみ使う
 * （毎サイクル getDynamicPropertyIds() を舐めるとパイプ数に比例して重くなるため）。
 */

import { world } from "@minecraft/server";
import { blockKey, isPipe } from "./util.js";

const PREFIX = "ipipe:p|";

/**
 * key → { typeId, carrierId, misses, carrierMisses }
 *   misses        ブロックが取れなかった連続回数（チャンクアンロードとの誤判定よけ）
 *   carrierMisses バッファエンティティが取れなかった連続回数
 */
const index = new Map();

/** 起動時に一度だけ動的プロパティを舐めてメモリ上のインデックスを作る。 */
export function rebuildIndex() {
  index.clear();
  for (const id of world.getDynamicPropertyIds()) {
    if (!id.startsWith(PREFIX)) continue;
    const value = world.getDynamicProperty(id);
    if (typeof value !== "string") {
      world.setDynamicProperty(id, undefined);
      continue;
    }
    const at = value.indexOf("|");
    const typeId = at >= 0 ? value.slice(0, at) : value;
    const carrierId = at >= 0 ? value.slice(at + 1) : "";
    if (!isPipe(typeId)) {
      world.setDynamicProperty(id, undefined);
      continue;
    }
    index.set(id.slice(PREFIX.length), { typeId, carrierId, misses: 0, carrierMisses: 0 });
  }
  return index.size;
}

export function get(key) {
  return index.get(key);
}

export function has(key) {
  return index.has(key);
}

/** 設置時の登録。既存エントリがあれば上書きする。 */
export function add(key, typeId, carrierId) {
  const entry = { typeId, carrierId, misses: 0, carrierMisses: 0 };
  index.set(key, entry);
  world.setDynamicProperty(PREFIX + key, `${typeId}|${carrierId}`);
  return entry;
}

/** バッファエンティティを張り替えたとき（消失からの自己修復）に呼ぶ。 */
export function setCarrier(key, carrierId) {
  const entry = index.get(key);
  if (!entry) return;
  entry.carrierId = carrierId;
  world.setDynamicProperty(PREFIX + key, `${entry.typeId}|${carrierId}`);
}

export function remove(key) {
  index.delete(key);
  world.setDynamicProperty(PREFIX + key, undefined);
}

/** 巡回用。イテレーション中に remove() できるよう配列にして返す。 */
export function entries() {
  return [...index.entries()];
}

export function size() {
  return index.size;
}

export { blockKey };
