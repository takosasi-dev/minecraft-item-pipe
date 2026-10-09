/**
 * 共通ユーティリティ — 方位・座標キー・コンテナ判定・アイテム 1 個移動。
 *
 * 名前空間はすべて `ipipe:` に統一している
 * （identifier・カスタムコンポーネント名・動的プロパティのプレフィックス）。
 */

/** 走査順は仕様どおり「上・下・北・南・東・西」で固定。 */
export const FACES = ["up", "down", "north", "south", "east", "west"];

/**
 * 反対の面のインデックス。FACES を「上下・北南・東西」の対で並べてあるので
 * 下位ビットを反転するだけでよい。
 */
export function oppositeIndex(faceIndex) {
  return faceIndex ^ 1;
}

/** 面 → 相対座標。Minecraft の north は -Z、west は -X。 */
export const OFFSET = {
  up: { x: 0, y: 1, z: 0 },
  down: { x: 0, y: -1, z: 0 },
  north: { x: 0, y: 0, z: -1 },
  south: { x: 0, y: 0, z: 1 },
  east: { x: 1, y: 0, z: 0 },
  west: { x: -1, y: 0, z: 0 },
};

export const PIPE = "ipipe:pipe";
export const BRANCH_PIPE = "ipipe:branch_pipe";
export const FILTER_PIPE = "ipipe:filter_pipe";
export const EXTRACT_PIPE = "ipipe:extract_pipe";
export const INSERT_PIPE = "ipipe:insert_pipe";
export const CARRIER = "ipipe:buffer_carrier";

/** ブロックステート名（バッファに荷物があるか）。 */
export const HAS_ITEM = "ipipe:has_item";

/**
 * 接続を表すブロックステート名。レッドストーンダストと同じで、
 * つながっている面にだけ腕（ジオメトリのボーン）が生える。
 */
export const FACE_STATE = {
  up: "ipipe:up",
  down: "ipipe:down",
  north: "ipipe:north",
  south: "ipipe:south",
  east: "ipipe:east",
  west: "ipipe:west",
};

const PIPE_TYPES = new Set([PIPE, BRANCH_PIPE, FILTER_PIPE, EXTRACT_PIPE, INSERT_PIPE]);

/**
 * スロットに特別な意味が無いコンテナ。どのスロットから吸っても・入れてもよい。
 */
export const CONTAINER_BLOCKS = new Set([
  "minecraft:chest",
  "minecraft:trapped_chest",
  "minecraft:barrel",
  "minecraft:hopper",
  "minecraft:dispenser",
  "minecraft:dropper",
  "minecraft:shulker_box",
  "minecraft:undyed_shulker_box",
  "minecraft:white_shulker_box",
  "minecraft:orange_shulker_box",
  "minecraft:magenta_shulker_box",
  "minecraft:light_blue_shulker_box",
  "minecraft:yellow_shulker_box",
  "minecraft:lime_shulker_box",
  "minecraft:pink_shulker_box",
  "minecraft:gray_shulker_box",
  "minecraft:light_gray_shulker_box",
  "minecraft:cyan_shulker_box",
  "minecraft:purple_shulker_box",
  "minecraft:blue_shulker_box",
  "minecraft:brown_shulker_box",
  "minecraft:green_shulker_box",
  "minecraft:red_shulker_box",
  "minecraft:black_shulker_box",
]);

/**
 * かまど系。スロットの意味が決まっているので、出し入れするスロットを固定する:
 *   0 材料 / 1 燃料 / 2 完成品
 * 吸い出しは完成品からだけ。入れるときは燃料なら燃料スロット、それ以外は材料スロット。
 * バニラのホッパーと同じ考え方。
 */
export const FURNACE_BLOCKS = new Set([
  "minecraft:furnace",
  "minecraft:lit_furnace",
  "minecraft:blast_furnace",
  "minecraft:lit_blast_furnace",
  "minecraft:smoker",
  "minecraft:lit_smoker",
]);

export const FURNACE_INPUT = 0;
export const FURNACE_FUEL = 1;
export const FURNACE_OUTPUT = 2;

/**
 * 燃料として扱うアイテム。網羅は諦めて、実際にかまどへ入れる代表的なものだけ。
 * ここに無い物は材料スロットへ入る（燃料を入れたいのに材料へ行ったら、ここに足す）。
 */
const FUEL_ITEMS = new Set([
  "minecraft:coal",
  "minecraft:charcoal",
  "minecraft:coal_block",
  "minecraft:lava_bucket",
  "minecraft:blaze_rod",
  "minecraft:dried_kelp_block",
  "minecraft:stick",
  "minecraft:bamboo",
  "minecraft:scaffolding",
  "minecraft:ladder",
  "minecraft:bookshelf",
  "minecraft:crafting_table",
  "minecraft:chest",
  "minecraft:barrel",
]);

/** 木材系はまとめて燃料扱いにする。 */
const FUEL_SUFFIXES = ["_planks", "_log", "_wood", "_stem", "_hyphae", "_sapling", "_fence", "_slab_wood"];

export function isFuel(typeId) {
  if (FUEL_ITEMS.has(typeId)) return true;
  return FUEL_SUFFIXES.some((suffix) => typeId.endsWith(suffix));
}

export function isPipe(typeId) {
  return PIPE_TYPES.has(typeId);
}

/** チェスト・樽・シュルカー・かまど系など、パイプがつなげる相手か。 */
export function isSupportedContainerBlock(typeId) {
  return CONTAINER_BLOCKS.has(typeId) || FURNACE_BLOCKS.has(typeId);
}

/**
 * 吸い出しに使うスロット。undefined なら全スロットを順に見てよい。
 */
export function pullSlotsOf(typeId) {
  return FURNACE_BLOCKS.has(typeId) ? [FURNACE_OUTPUT] : undefined;
}

/**
 * 押し込むスロット。undefined なら addItem に任せる（どこでもよい）。
 */
export function pushSlotOf(typeId, item) {
  if (!FURNACE_BLOCKS.has(typeId)) return undefined;
  return isFuel(item.typeId) ? FURNACE_FUEL : FURNACE_INPUT;
}

/** ブロックを一意に指すキー。動的プロパティの ID にもそのまま使う。 */
export function blockKey(dimensionId, loc) {
  return `${dimensionId}|${loc.x}|${loc.y}|${loc.z}`;
}

/** blockKey() の逆変換。壊れたキーは undefined。 */
export function parseBlockKey(key) {
  const parts = key.split("|");
  if (parts.length !== 4) return undefined;
  const [dimensionId, x, y, z] = parts;
  const location = { x: Number(x), y: Number(y), z: Number(z) };
  if (!Number.isFinite(location.x) || !Number.isFinite(location.y) || !Number.isFinite(location.z)) {
    return undefined;
  }
  return { dimensionId, location };
}

/** ブロックの中心座標。エンティティのスポーンとアイテムのドロップに使う。 */
export function centerOf(loc) {
  return { x: loc.x + 0.5, y: loc.y + 0.5, z: loc.z + 0.5 };
}

/** 隣接ブロック。ワールド外・未ロードチャンクでは undefined。 */
export function neighborBlock(block, face) {
  try {
    return block.offset(OFFSET[face]);
  } catch {
    return undefined;
  }
}

/** 対応コンテナ（バニラ側）の Container。対象外ブロックなら undefined。 */
export function vanillaContainer(block) {
  if (!block || !isSupportedContainerBlock(block.typeId)) return undefined;
  try {
    return block.getComponent("minecraft:inventory")?.container;
  } catch {
    return undefined;
  }
}

/** エンティティのインベントリ Container。 */
export function entityContainer(entity) {
  if (!entity) return undefined;
  try {
    return entity.getComponent("minecraft:inventory")?.container;
  } catch {
    return undefined;
  }
}

/** 中身が入っている最初のスロット番号。無ければ -1。 */
export function firstFilledSlot(container, accept) {
  for (let i = 0; i < container.size; i += 1) {
    const item = container.getItem(i);
    if (!item) continue;
    if (accept && !accept(item)) continue;
    return i;
  }
  return -1;
}

/**
 * そのコンテナが item を 1 個受け取れるか（空きスロット or 積み増しできる同種スタック）。
 * 押し出し先の候補判定に使う。副作用は起こさない。
 */
export function canAccept(container, item) {
  if (!container) return false;
  if (container.emptySlotsCount > 0) return true;
  for (let i = 0; i < container.size; i += 1) {
    const slot = container.getItem(i);
    if (!slot) return true;
    if (slot.amount >= slot.maxAmount) continue;
    if (slot.isStackableWith(item)) return true;
  }
  return false;
}

/** 指定スロットが item を 1 個受け取れるか（かまどのようにスロットが決まっている相手用）。 */
export function canAcceptInSlot(container, slot, item) {
  if (!container || slot >= container.size) return false;
  const current = container.getItem(slot);
  if (!current) return true;
  if (!current.isStackableWith(item)) return false;
  return current.amount < current.maxAmount;
}

/** src の slot から dst の指定スロットへ 1 個だけ移す。 */
export function moveOneToSlot(src, srcSlot, dst, dstSlot) {
  const stack = src.getItem(srcSlot);
  if (!stack) return false;

  const target = dst.getItem(dstSlot);
  if (target) {
    if (!target.isStackableWith(stack) || target.amount >= target.maxAmount) return false;
    target.amount += 1;
    dst.setItem(dstSlot, target);
  } else {
    const one = stack.clone();
    one.amount = 1;
    dst.setItem(dstSlot, one);
  }

  if (stack.amount > 1) {
    stack.amount -= 1;
    src.setItem(srcSlot, stack);
  } else {
    src.setItem(srcSlot, undefined);
  }
  return true;
}

/**
 * src の slot から dst へアイテムを 1 個だけ移す。
 *
 * ItemStack をそのまま addItem に渡すので、エンチャント・耐久値・カスタム名などの
 * データは Container API 側で保持される（手動のシリアライズは一切行わない）。
 *
 * @returns 移せたら true
 */
export function moveOne(src, slot, dst) {
  const stack = src.getItem(slot);
  if (!stack) return false;

  const one = stack.clone();
  one.amount = 1;
  const leftover = dst.addItem(one);
  if (leftover) return false; // 満杯だった

  if (stack.amount > 1) {
    stack.amount -= 1;
    src.setItem(slot, stack);
  } else {
    src.setItem(slot, undefined);
  }
  return true;
}
