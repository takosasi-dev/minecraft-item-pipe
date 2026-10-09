/**
 * 設置・破壊・右クリックの処理。
 *
 * ここはあえてブロックのカスタムコンポーネント（`minecraft:custom_components`）を使わず、
 * ワールドイベントだけで組んでいる。カスタムコンポーネントを使うと、
 * スクリプト側が何かの理由で読み込めなかったときに「登録されていないコンポーネントを
 * 参照しているブロック」が丸ごと読み込み失敗し、ブロックそのものが
 * クリエイティブにも /give にも出てこなくなるため。
 * ワールドイベント方式なら、最悪スクリプトが止まってもブロックは存在し続ける。
 */

import { world, system, EquipmentSlot } from "@minecraft/server";
import {
  FACES,
  FILTER_PIPE,
  OFFSET,
  blockKey,
  centerOf,
  entityContainer,
  isPipe,
  moveOne,
} from "./util.js";
import { syncAppearance } from "./transport.js";
import * as registry from "./registry.js";
import {
  bufferContainer,
  carrierOf,
  dropBuffer,
  getFilter,
  removeCarrier,
  spawnCarrier,
  toggleFilter,
} from "./buffer.js";
import { openFilterForm } from "./filter_ui.js";

/** 右クリックの連射よけ。player.id → 最後に処理した tick。 */
const lastInteractTick = new Map();
const INTERACT_COOLDOWN_TICKS = 6;

// ---- 設置 -------------------------------------------------------------------

/**
 * そのパイプにバッファエンティティとレジストリ登録があることを保証する。
 * 既にエントリがあってエンティティも生きていれば何もしない（何度呼んでも安全）。
 */
export function ensureRegistered(dimension, location, typeId) {
  const key = blockKey(dimension.id, location);
  const existing = registry.get(key);
  if (existing && carrierOf(existing)) return existing;

  const carrier = spawnCarrier(dimension, location);
  return registry.add(key, typeId, carrier.id);
}

/**
 * その座標と隣接 6 マスのパイプについて見た目（接続の腕）を更新する。
 * グローバルタイマーも毎サイクル揃えるが、設置・破壊の瞬間に反映させるために呼ぶ。
 */
export function refreshAround(dimension, location) {
  refreshOne(dimension, location);
  for (const face of FACES) {
    const offset = OFFSET[face];
    refreshOne(dimension, {
      x: location.x + offset.x,
      y: location.y + offset.y,
      z: location.z + offset.z,
    });
  }
}

function refreshOne(dimension, location) {
  let block;
  try {
    block = dimension.getBlock(location);
  } catch {
    return;
  }
  if (!block || !isPipe(block.typeId)) return;
  const entry = registry.get(blockKey(dimension.id, location));
  syncAppearance(block, bufferContainer(carrierOf(entry)));
}

// ---- 破壊・爆発 -------------------------------------------------------------

/**
 * バッファの中身をその場に落とし、隠しエンティティとレジストリ登録を消す。
 * 破壊・爆発の共通口。何度呼んでも安全。
 */
export function teardown(dimension, location) {
  const key = blockKey(dimension.id, location);
  const entry = registry.get(key);
  if (!entry) return;
  const carrier = carrierOf(entry);
  if (carrier) {
    dropBuffer(dimension, location, carrier);
    removeCarrier(carrier);
  }
  registry.remove(key);
  // 残った隣のパイプは、こちらへ伸ばしていた腕を引っ込める。
  refreshAround(dimension, location);
}

// ---- 右クリック -------------------------------------------------------------

function actionBar(player, translate, ...withArgs) {
  try {
    player.onScreenDisplay.setActionBar({ translate, with: withArgs.map(String) });
  } catch {
    /* 表示できなくても本処理には影響しない */
  }
}

/** 「minecraft:iron_ingot」→「iron_ingot」。UI とメッセージの表示用。 */
export function shortName(typeId) {
  const at = typeId.indexOf(":");
  return at >= 0 ? typeId.slice(at + 1) : typeId;
}

function heldItem(player) {
  try {
    return player.getComponent("minecraft:equippable")?.getEquipment(EquipmentSlot.Mainhand);
  } catch {
    return undefined;
  }
}

/**
 * 通常パイプ・分岐パイプの右クリック。
 *
 * Bedrock のカスタムブロックはコンテナ UI を開けないため、仕様書の
 * 「バッファを普通のコンテナとして開放する」は 1 個ずつの出し入れで代替している:
 *   荷物あり → 取り出してプレイヤーへ
 *   荷物なし + 手に何か持っている → 手持ちから 1 個入れる
 */
export function interactWithBuffer(player, block) {
  const entry = registry.get(blockKey(block.dimension.id, block.location));
  const carrier = carrierOf(entry);
  const buffer = bufferContainer(carrier);
  if (!buffer) return;

  const stored = buffer.getItem(0);
  if (stored) {
    const inventory = entityContainer(player);
    const leftover = inventory ? inventory.addItem(stored) : stored;
    if (leftover) {
      try {
        block.dimension.spawnItem(leftover, centerOf(block.location));
      } catch {
        return; // 落とせないなら取り出さない（消さないことを優先）
      }
    }
    buffer.setItem(0, undefined);
    actionBar(player, "ipipe.msg.take", shortName(stored.typeId));
    return;
  }

  const hand = heldItem(player);
  if (!hand) {
    actionBar(player, "ipipe.msg.empty");
    return;
  }
  const inventory = entityContainer(player);
  if (!inventory) return;
  if (moveOne(inventory, player.selectedSlotIndex, buffer)) {
    actionBar(player, "ipipe.msg.put", shortName(hand.typeId));
  }
}

/**
 * フィルターパイプの右クリック。
 *
 * 手に持っているアイテム → その typeId をホワイトリストに登録／解除
 * 素手                   → 現在の登録内容を一覧するフォームを開く
 *
 * 仕様書の「現物設置方式」はカスタムブロックにインベントリが持てないため、
 * 「持っているアイテムをかざして登録する」形に置き換えている。
 * 登録されるのは typeId だけなので、参照用アイテムを吸われる心配も無い。
 */
export function interactWithFilter(player, block) {
  const entry = registry.get(blockKey(block.dimension.id, block.location));
  const carrier = carrierOf(entry);
  if (!carrier) return;

  const hand = heldItem(player);
  if (!hand) {
    openFilterForm(player, carrier);
    return;
  }

  const result = toggleFilter(carrier, hand.typeId);
  if (result === "added") actionBar(player, "ipipe.msg.filter.added", shortName(hand.typeId));
  else if (result === "removed") actionBar(player, "ipipe.msg.filter.removed", shortName(hand.typeId));
  else actionBar(player, "ipipe.msg.filter.full");
}

/** パイプ 1 個ぶんの右クリック処理の入口。 */
export function handleInteract(player, block) {
  if (block.typeId === FILTER_PIPE) interactWithFilter(player, block);
  else interactWithBuffer(player, block);
}

// ---- ワールドイベント -------------------------------------------------------

export function registerWorldEvents() {
  world.afterEvents.playerPlaceBlock.subscribe((e) => {
    const block = e.block;
    if (!isPipe(block?.typeId)) return;
    const { dimension, location, typeId } = block;
    try {
      ensureRegistered(dimension, location, typeId);
      refreshAround(dimension, location);
    } catch (err) {
      console.error(`[ipipe] register on place failed: ${err}`);
    }
  });

  world.afterEvents.playerBreakBlock.subscribe((e) => {
    const typeId = e.brokenBlockPermutation?.type?.id;
    if (!isPipe(typeId)) return;
    teardown(e.dimension ?? e.block.dimension, e.block.location);
  });

  // 爆発でパイプが飛んだ場合。
  world.afterEvents.blockExplode.subscribe((e) => {
    const typeId = e.explodedBlockPermutation?.type?.id;
    if (!isPipe(typeId)) return;
    teardown(e.dimension ?? e.block.dimension, e.block.location);
  });

  /**
   * 右クリック。スニークしていないときだけ横取りして、パイプの操作に使う
   * （バニラのチェストと同じ感覚。スニーク中はブロックを置く動作を邪魔しない）。
   *
   * 押しっぱなしだと同じイベントが何度も飛んでくるので、プレイヤーごとに
   * 一定 tick のあいだは 1 回しか処理しない。これをやらないと、
   * アイテムが連続で吸い込まれたりフォームが開閉を繰り返したりする。
   */
  world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
    const block = e.block;
    const player = e.player;
    if (!block || !player || !isPipe(block.typeId)) return;
    if (player.isSneaking) return;

    e.cancel = true;

    const now = system.currentTick;
    const last = lastInteractTick.get(player.id);
    if (last !== undefined && now - last < INTERACT_COOLDOWN_TICKS) return;
    lastInteractTick.set(player.id, now);

    system.run(() => {
      try {
        handleInteract(player, block);
      } catch (err) {
        console.error(`[ipipe] interact failed: ${err}`);
      }
    });
  });

  // 動作確認用: /scriptevent ipipe:status で登録数を出す。
  system.afterEvents.scriptEventReceive.subscribe((e) => {
    if (e.id !== "ipipe:status") return;
    const message = `[ipipe] 稼働中 / 登録パイプ ${registry.size()} 個`;
    console.log(message);
    e.sourceEntity?.sendMessage?.(message);
  });
}

export { getFilter };
