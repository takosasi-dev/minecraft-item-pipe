/**
 * 搬送ロジック（全パイプ共通）— 単一のグローバルタイマーが呼ぶ。
 *
 * 毎サイクル、レジストリに載っている座標を順に処理する:
 *   1. レッドストーン電力が 0 より大きければ何もしない
 *   2. バッファが空でなければ「押し出しフェーズ」だけ
 *   3. バッファが空なら「吸い出しフェーズ」だけ
 *
 * 通常パイプ・分岐パイプ・フィルターパイプはすべてこの 1 本を共有する。
 * 分岐の振り分け（ラウンドロビン）は押し出しフェーズに最初から入っているので、
 * 出口が 1 個でも 2 個以上でも同じコードで矛盾なく動く。
 */

import { world } from "@minecraft/server";
import {
  EXTRACT_PIPE,
  FACES,
  FACE_STATE,
  FILTER_PIPE,
  HAS_ITEM,
  INSERT_PIPE,
  blockKey,
  canAccept,
  canAcceptInSlot,
  entityContainer,
  isPipe,
  isSupportedContainerBlock,
  moveOne,
  moveOneToSlot,
  neighborBlock,
  oppositeIndex,
  parseBlockKey,
  pullSlotsOf,
  pushSlotOf,
  vanillaContainer,
} from "./util.js";
import * as registry from "./registry.js";
import {
  MATCH_FACE_AUTO,
  bufferContainer,
  carrierOf,
  dropBuffer,
  forgetFace,
  getFilter,
  getMatchFace,
  inMask,
  lastFaceIndex,
  markInput,
  markOutput,
  outMask,
  removeCarrier,
  setLastFaceIndex,
  spawnCarrier,
} from "./buffer.js";

/** 搬送間隔（バニラホッパーと同じ 8 tick = 0.4 秒）。 */
export const CYCLE_TICKS = 8;

/**
 * 同一座標がこの回数だけ連続で失敗したら手を打つ。
 * チャンクアンロード中の一時的な取得失敗を「消えた」と誤判定しないための猶予。
 */
export const FAIL_LIMIT = 10;

// ---- 1 パイプぶんの処理 -----------------------------------------------------

/** 隣がパイプなら、その隠しエンティティ（バッファ兼・状態の置き場）。 */
function carrierAt(block) {
  if (!isPipe(block.typeId)) return undefined;
  const entry = registry.get(blockKey(block.dimension.id, block.location));
  return entry ? carrierOf(entry) : undefined;
}

/** そのパイプのバッファ（隠しエンティティのスロット 0 を持つコンテナ）。 */
function bufferOfKey(key) {
  const entry = registry.get(key);
  if (!entry) return undefined;
  return bufferContainer(carrierOf(entry));
}

/**
 * 吸い出し元として使えるコンテナ。パイプなら相手のバッファ。
 *
 * 種類ごとの制限:
 *   搬出パイプ … コンテナからだけ吸う（パイプからは吸わない）
 *   搬入パイプ … パイプからだけ吸う（コンテナからは吸わない）
 *   その他     … どちらからでも
 */
function sourcePort(selfType, neighbor) {
  const neighborIsPipe = isPipe(neighbor.typeId);
  if (selfType === EXTRACT_PIPE && neighborIsPipe) return undefined;
  if (selfType === INSERT_PIPE && !neighborIsPipe) return undefined;

  if (neighborIsPipe) {
    const container = bufferOfKey(blockKey(neighbor.dimension.id, neighbor.location));
    return container ? { container, slots: undefined } : undefined;
  }
  const container = vanillaContainer(neighbor);
  if (!container) return undefined;
  // かまど系は完成品スロットからだけ吸い出す。
  return { container, slots: pullSlotsOf(neighbor.typeId) };
}

/**
 * 押し出し先として使えるコンテナ。
 * 相手がパイプの場合は「そのバッファが空であること」が条件
 * （既に荷物を持っているパイプへは押し出さない）。
 *
 * 種類ごとの制限:
 *   搬出パイプ     … パイプへだけ出す（コンテナへは戻さない）
 *   搬入パイプ     … コンテナへだけ出す（パイプへは戻さない）
 *   フィルターパイプ … 一致した物と一致しない物で出口を分ける（matched 引数）
 *
 * @param matched フィルターパイプのときだけ true/false。他は undefined。
 * @param matchFace 手動指定の一致側（-1 なら自動）
 */
function destinationPort(selfType, neighbor, faceIndex, matched, matchFace, item) {
  const neighborIsPipe = isPipe(neighbor.typeId);
  if (selfType === EXTRACT_PIPE && !neighborIsPipe) return undefined;
  if (selfType === INSERT_PIPE && neighborIsPipe) return undefined;

  if (selfType === FILTER_PIPE && matched !== undefined) {
    // 手動指定があるならその面だけが一致側。無ければ「コンテナ側 / パイプ側」で分ける。
    const isMatchSide =
      matchFace === MATCH_FACE_AUTO
        ? !neighborIsPipe || neighbor.typeId === INSERT_PIPE
        : faceIndex === matchFace;
    if (matched !== isMatchSide) return undefined;
  }

  if (neighborIsPipe) {
    const container = bufferOfKey(blockKey(neighbor.dimension.id, neighbor.location));
    if (!container) return undefined;
    return container.getItem(0) ? undefined : { container, slot: undefined };
  }
  const container = vanillaContainer(neighbor);
  if (!container) return undefined;
  // かまど系は燃料なら燃料スロット、それ以外は材料スロットへ。
  return { container, slot: pushSlotOf(neighbor.typeId, item) };
}

/** 0..n-1 の配列。全スロット走査用。 */
function range(n) {
  const out = [];
  for (let i = 0; i < n; i += 1) out.push(i);
  return out;
}

/** フィルター欄に載っているか。空欄のときは「一致しない」扱い（そのまま素通しする）。 */
export function matchesFilter(filter, item) {
  if (!filter || filter.length === 0) return false;
  return filter.includes(item.typeId);
}

/** レッドストーンで止まっているか。 */
export function isPowered(block) {
  try {
    return (block.getRedstonePower() ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * 吸い出しフェーズ。6 面を固定順で走査し、最初に見つかった 1 個だけ取り込む。
 * 「出口」として使った実績のある面からは吸い出さない（逆流防止。buffer.js 参照）。
 *
 * フィルターパイプもここでは選り好みしない。仕分けは押し出し側で行う。
 */
export function pullPhase(block, buffer, carrier) {
  const blocked = outMask(carrier);

  for (let faceIndex = 0; faceIndex < FACES.length; faceIndex += 1) {
    const neighbor = neighborBlock(block, FACES[faceIndex]);
    if (!neighbor) continue;
    const port = sourcePort(block.typeId, neighbor);
    if (!port) {
      // 隣がコンテナでなくなったなら、覚えていた役割は捨てる
      if (blocked & (1 << faceIndex)) forgetFace(carrier, faceIndex);
      continue;
    }
    if (blocked & (1 << faceIndex)) continue;

    const source = port.container;
    const slots = port.slots ?? range(source.size);
    for (const slot of slots) {
      if (slot >= source.size) continue;
      const item = source.getItem(slot);
      if (!item) continue;
      if (moveOne(source, slot, buffer)) {
        markInput(carrier, faceIndex);
        // 相手もパイプなら、相手側から見ればこちらは「出口」。
        // 両側で役割を揃えておかないとパイプ同士でアイテムを取り合う。
        const other = carrierAt(neighbor);
        if (other) markOutput(other, oppositeIndex(faceIndex));
        return true;
      }
      // バッファが受け取れなかった＝このサイクルで入れる先が無い
      return false;
    }
  }
  return false;
}

/**
 * 押し出しフェーズ。ラウンドロビンで「前回使った面の次」から走査する。
 * 出口が 1 個しか無い場合も同じ経路を通る（結果的に毎回その面が選ばれる）。
 * 「入口」として使った実績のある面へは押し出さない（逆流防止）。
 *
 * @param filter フィルターパイプのときだけ渡す。仕分けはここで効く。
 */
export function pushPhase(block, buffer, carrier, filter) {
  const item = buffer.getItem(0);
  if (!item) return false;

  const isFilter = block.typeId === FILTER_PIPE;
  const matched = isFilter ? matchesFilter(filter, item) : undefined;
  const matchFace = isFilter ? getMatchFace(carrier) : MATCH_FACE_AUTO;

  const blocked = inMask(carrier);
  const start = (lastFaceIndex(carrier) + 1) % FACES.length;
  for (let i = 0; i < FACES.length; i += 1) {
    const faceIndex = (start + i) % FACES.length;
    const neighbor = neighborBlock(block, FACES[faceIndex]);
    if (!neighbor) continue;
    const port = destinationPort(block.typeId, neighbor, faceIndex, matched, matchFace, item);
    if (!port) {
      if (blocked & (1 << faceIndex)) forgetFace(carrier, faceIndex);
      continue;
    }
    if (blocked & (1 << faceIndex)) continue;

    const destination = port.container;
    if (port.slot === undefined) {
      if (!canAccept(destination, item)) continue;
      if (!moveOne(buffer, 0, destination)) continue;
    } else {
      if (!canAcceptInSlot(destination, port.slot, item)) continue;
      if (!moveOneToSlot(buffer, 0, destination, port.slot)) continue;
    }
    setLastFaceIndex(carrier, faceIndex);
    markOutput(carrier, faceIndex);
    // 渡した相手がパイプなら、相手から見ればこちらは「入口」。
    const other = carrierAt(neighbor);
    if (other) markInput(other, oppositeIndex(faceIndex));
    return true;
  }
  return false;
}

/**
 * 見た目（ブロックステート）を実態に合わせる。
 *
 *   ipipe:has_item                バッファに荷物があるか（発光の切り替え）
 *   ipipe:up / down / north / …   その面につながる相手がいるか（腕の生え方）
 *
 * レッドストーンダストと同じで、隣にパイプか対応コンテナがある面にだけ腕が伸びる。
 * 変化があったときだけ setPermutation を呼ぶ（毎サイクル呼ぶとブロック更新が走るため）。
 */
export function syncAppearance(block, buffer) {
  try {
    let permutation = block.permutation;
    let changed = false;

    const hasItem = buffer ? !!buffer.getItem(0) : false;
    if (permutation.getState(HAS_ITEM) !== hasItem) {
      permutation = permutation.withState(HAS_ITEM, hasItem);
      changed = true;
    }

    for (const face of FACES) {
      const neighbor = neighborBlock(block, face);
      const connected =
        !!neighbor && (isPipe(neighbor.typeId) || isSupportedContainerBlock(neighbor.typeId));
      const state = FACE_STATE[face];
      if (permutation.getState(state) !== connected) {
        permutation = permutation.withState(state, connected);
        changed = true;
      }
    }

    if (changed) block.setPermutation(permutation);
    return changed;
  } catch {
    return false; // 直後に壊された等。次サイクルで揃う
  }
}

function processPipe(key, entry) {
  const parsed = parseBlockKey(key);
  if (!parsed) {
    registry.remove(key);
    return;
  }

  let block;
  try {
    block = world.getDimension(parsed.dimensionId).getBlock(parsed.location);
  } catch {
    block = undefined;
  }

  // 取れない（未ロード）／もう ipipe: 系ではない（コマンド等で消された）
  if (!block || !isPipe(block.typeId)) {
    entry.misses += 1;
    if (entry.misses < FAIL_LIMIT) return;
    if (block) {
      // ロードされているのにパイプが無い＝本当に消えている。
      // 取り残された隠しエンティティを中身ごと片付ける。
      const carrier = carrierOf(entry);
      if (carrier) {
        dropBuffer(block.dimension, parsed.location, carrier);
        removeCarrier(carrier);
      }
    }
    registry.remove(key);
    return;
  }
  entry.misses = 0;

  let carrier = carrierOf(entry);
  if (!carrier) {
    // チャンクは load されているのにエンティティが引けない場合がある。
    // 一定回数続いたら本当に失われたと見て、空のバッファを作り直す。
    entry.carrierMisses += 1;
    if (entry.carrierMisses < FAIL_LIMIT) return;
    entry.carrierMisses = 0;
    try {
      carrier = spawnCarrier(block.dimension, parsed.location);
    } catch {
      return;
    }
    registry.setCarrier(key, carrier.id);
  } else {
    entry.carrierMisses = 0;
  }

  const buffer = bufferContainer(carrier);
  if (!buffer) return;

  // レッドストーンで停止中でも、バッファの中身と見た目だけは合わせておく。
  if (isPowered(block)) {
    syncAppearance(block, buffer);
    return;
  }

  if (buffer.getItem(0)) {
    const filter = block.typeId === FILTER_PIPE ? getFilter(carrier) : undefined;
    pushPhase(block, buffer, carrier, filter);
  } else {
    pullPhase(block, buffer, carrier);
  }

  syncAppearance(block, buffer);
}

/** グローバルタイマーの本体。1 サイクルで全パイプを 1 回ずつ処理する。 */
export function runCycle() {
  for (const [key, entry] of registry.entries()) {
    try {
      processPipe(key, entry);
    } catch (e) {
      console.error(`[ipipe] cycle failed at ${key}: ${e}`);
    }
  }
}

export { entityContainer };
