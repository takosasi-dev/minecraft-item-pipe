/**
 * 搬送ロジックのテストハーネス。
 *
 *   node tools/harness/test.mjs
 *
 * node_modules/@minecraft/* に置いたスタブを使って、BP の実スクリプトを
 * そのまま読み込んで走らせている（スクリプトのコピーは持たない）。
 * ゲーム内の挙動そのものを保証するものではないが、
 * 「例外を投げずに、期待した状態遷移をするか」はここで確かめられる。
 */

import {
  Container,
  ItemStack,
  advanceTicks,
  allEntities,
  resetWorld,
  world,
} from "@minecraft/server";

import * as registry from "../../ItemPipeBP/scripts/registry.js";
import { runCycle } from "../../ItemPipeBP/scripts/transport.js";
import {
  ensureRegistered,
  teardown,
  handleInteract,
  registerWorldEvents,
} from "../../ItemPipeBP/scripts/pipes.js";
import {
  bufferContainer,
  carrierOf,
  getFilter,
  getMatchFace,
  setFilter,
  setMatchFace,
} from "../../ItemPipeBP/scripts/buffer.js";
import { openFilterForm, resetFormState } from "../../ItemPipeBP/scripts/filter_ui.js";
import { blockKey, FACES, FACE_STATE, HAS_ITEM } from "../../ItemPipeBP/scripts/util.js";
import { pendingSelections, resetFormStubs, shownForms } from "@minecraft/server-ui";

// ---- ごく小さなテストランナー ------------------------------------------------

let passed = 0;
const failures = [];
const tests = [];

/** テストは一旦集めて、最後に順番に走らせる（フォームの検証で await を使うため）。 */
function test(name, fn) {
  tests.push({ name, fn });
}

/** 積まれた Promise のコールバックを処理させる。 */
function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

/** tick を進めつつ Promise も消化する（フォームの再試行を待つとき用）。 */
async function advanceWithPromises(ticks, step = 3) {
  for (let done = 0; done < ticks; done += step) {
    advanceTicks(Math.min(step, ticks - done));
    await flush();
  }
}

async function runAll() {
  for (const { name, fn } of tests) {
    resetWorld();
    registry.rebuildIndex();
    resetFormState();
    resetFormStubs();
    try {
      await fn();
      passed += 1;
      console.log(`  ok  ${name}`);
    } catch (e) {
      failures.push({ name, error: e });
      console.error(`  NG  ${name}\n      ${e && e.stack ? e.stack.split("\n")[0] : e}`);
    }
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message ?? "assertion failed");
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message ?? "not equal"}: expected ${expected}, got ${actual}`);
  }
}

// ---- セットアップ用ヘルパー --------------------------------------------------

const DIM = "minecraft:overworld";

function dimension() {
  return world.getDimension(DIM);
}

function placePipe(loc, typeId = "ipipe:pipe") {
  const dim = dimension();
  const block = dim.place(loc, typeId, { [HAS_ITEM]: false });
  ensureRegistered(dim, loc, typeId);
  return block;
}

function pipeBuffer(loc) {
  return bufferContainer(carrierOf(registry.get(blockKey(DIM, loc))));
}

function chest(loc, contents = []) {
  const block = dimension().placeContainer(loc, "minecraft:chest", 27);
  const container = block.getComponent("minecraft:inventory").container;
  for (const item of contents) container.addItem(item);
  return container;
}

function countIn(container, typeId) {
  let total = 0;
  for (let i = 0; i < container.size; i += 1) {
    const item = container.getItem(i);
    if (item && item.typeId === typeId) total += item.amount;
  }
  return total;
}

function iron(amount = 1) {
  return new ItemStack("minecraft:iron_ingot", amount);
}

function gold(amount = 1) {
  return new ItemStack("minecraft:gold_ingot", amount);
}

function cycles(n) {
  for (let i = 0; i < n; i += 1) runCycle();
}

function makePlayer() {
  const inv = new Container(36);
  return {
    id: "test-player",
    location: { x: 0, y: 0, z: 0 },
    selectedSlotIndex: 0,
    isSneaking: false,
    inventory: inv,
    getComponent(id) {
      if (id === "minecraft:inventory") return { container: inv };
      if (id === "minecraft:equippable") return { getEquipment: () => inv.getItem(0) };
      return undefined;
    },
    onScreenDisplay: { setActionBar() {} },
  };
}

// ---- テスト本体 --------------------------------------------------------------

console.log("item transport pipes — harness");

test("チェスト → 通常パイプ → チェスト に搬送される", () => {
  const src = chest({ x: 0, y: 0, z: 0 }, [iron(3)]);
  placePipe({ x: 1, y: 0, z: 0 });
  const dst = chest({ x: 2, y: 0, z: 0 });

  cycles(6);

  assertEqual(countIn(dst, "minecraft:iron_ingot"), 3, "下流チェストの個数");
  assertEqual(countIn(src, "minecraft:iron_ingot"), 0, "上流チェストの残り");
});

test("パイプ 3 連でも一方向に流れ、アイテムが消えない", () => {
  const src = chest({ x: 0, y: 0, z: 0 }, [iron(3)]);
  placePipe({ x: 1, y: 0, z: 0 });
  placePipe({ x: 2, y: 0, z: 0 });
  placePipe({ x: 3, y: 0, z: 0 });
  const dst = chest({ x: 4, y: 0, z: 0 });

  cycles(30);

  assertEqual(countIn(dst, "minecraft:iron_ingot"), 3, "終端チェスト");
  assertEqual(countIn(src, "minecraft:iron_ingot"), 0, "始点チェスト");
});

test("搬送はサイクルあたり 1 個ずつ", () => {
  chest({ x: 0, y: 0, z: 0 }, [iron(10)]);
  placePipe({ x: 1, y: 0, z: 0 });
  const dst = chest({ x: 2, y: 0, z: 0 });

  cycles(2); // 1 サイクル目で吸い出し、2 サイクル目で押し出し
  assertEqual(countIn(dst, "minecraft:iron_ingot"), 1, "2 サイクル後の到達数");
});

test("バッファの有無がブロックステートに出る", () => {
  chest({ x: 0, y: 0, z: 0 }, [iron(1)]);
  const pipe = placePipe({ x: 1, y: 0, z: 0 });
  chest({ x: 2, y: 0, z: 0 });

  runCycle(); // 吸い出し
  assertEqual(pipe.permutation.getState(HAS_ITEM), true, "吸い出し後");
  runCycle(); // 押し出し
  assertEqual(pipe.permutation.getState(HAS_ITEM), false, "押し出し後");
});

test("分岐パイプは 2 つの出口へラウンドロビンで配る", () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:branch_pipe");
  const north = chest({ x: 0, y: 0, z: -1 });
  const south = chest({ x: 0, y: 0, z: 1 });

  // 出口だけの状態にして、毎サイクル手でバッファへ 1 個入れて押し出させる
  for (let i = 0; i < 4; i += 1) {
    pipeBuffer(loc).setItem(0, iron(1));
    runCycle();
  }

  assertEqual(countIn(north, "minecraft:iron_ingot"), 2, "北のチェスト");
  assertEqual(countIn(south, "minecraft:iron_ingot"), 2, "南のチェスト");
});

test("フィルターパイプは一致した物をコンテナ側、それ以外をパイプ側へ仕分ける", () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:filter_pipe");
  const matchChest = chest({ x: 0, y: 0, z: -1 }); // 北: コンテナ側
  const passLoc = { x: 0, y: 0, z: 1 }; // 南: パイプ側
  placePipe(passLoc);
  setFilter(carrierOf(registry.get(blockKey(DIM, loc))), ["minecraft:iron_ingot"]);

  pipeBuffer(loc).setItem(0, iron(1));
  runCycle();
  assertEqual(countIn(matchChest, "minecraft:iron_ingot"), 1, "一致した鉄はチェストへ");

  pipeBuffer(loc).setItem(0, gold(1));
  runCycle();
  assertEqual(countIn(pipeBuffer(passLoc), "minecraft:gold_ingot"), 1, "一致しない金はパイプへ");
  assertEqual(countIn(matchChest, "minecraft:gold_ingot"), 0, "金はチェストに入らない");
});

test("一致側の出口を手で指定すると自動判定より優先される", () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:filter_pipe");
  const carrier = carrierOf(registry.get(blockKey(DIM, loc)));
  chest({ x: 0, y: 0, z: -1 }); // 北: コンテナ（自動なら一致側）
  const eastChest = chest({ x: 1, y: 0, z: 0 }); // 東: これを一致側に指定する

  setFilter(carrier, ["minecraft:iron_ingot"]);
  setMatchFace(carrier, FACES.indexOf("east"));

  pipeBuffer(loc).setItem(0, iron(1));
  runCycle();

  assertEqual(countIn(eastChest, "minecraft:iron_ingot"), 1, "指定した東へ出る");
});

test("フィルター欄が空なら全部そのまま通す（一致なし扱い）", () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:filter_pipe");
  const sideChest = chest({ x: 0, y: 0, z: -1 });
  const passLoc = { x: 0, y: 0, z: 1 };
  placePipe(passLoc);

  pipeBuffer(loc).setItem(0, gold(1));
  runCycle();

  assertEqual(countIn(pipeBuffer(passLoc), "minecraft:gold_ingot"), 1, "パイプ側へ流れる");
  assertEqual(countIn(sideChest, "minecraft:gold_ingot"), 0, "コンテナ側へは入らない");
});

test("搬出パイプはコンテナから吸ってパイプへだけ出す", () => {
  const src = chest({ x: -1, y: 0, z: 0 }, [iron(2)]);
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:extract_pipe");
  const sideChest = chest({ x: 1, y: 0, z: 0 }); // 東のチェストへは出さないはず
  const pipeLoc = { x: 0, y: 0, z: 1 };
  placePipe(pipeLoc);

  cycles(10);

  const heldInNetwork =
    countIn(pipeBuffer(loc), "minecraft:iron_ingot") +
    countIn(pipeBuffer(pipeLoc), "minecraft:iron_ingot");
  assertEqual(heldInNetwork, 2, "2 個ともパイプ側に入っている");
  assertEqual(countIn(sideChest, "minecraft:iron_ingot"), 0, "コンテナへは出さない");
  assertEqual(countIn(src, "minecraft:iron_ingot"), 0, "上流チェストからは吸い出す");
});

test("搬入パイプはパイプから吸ってコンテナへだけ出す", () => {
  const srcChest = chest({ x: -1, y: 0, z: 0 }, [iron(2)]); // ここからは吸わない
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:insert_pipe");
  const dst = chest({ x: 1, y: 0, z: 0 });
  const upstream = { x: 0, y: 0, z: 1 };
  placePipe(upstream);
  pipeBuffer(upstream).setItem(0, gold(1));

  cycles(3);

  assertEqual(countIn(dst, "minecraft:gold_ingot"), 1, "パイプから受けてチェストへ入れる");
  assertEqual(countIn(srcChest, "minecraft:iron_ingot"), 2, "コンテナからは吸わない");
});

test("搬出パイプ → パイプ → 搬入パイプ で一方向に流れる", () => {
  const src = chest({ x: -1, y: 0, z: 0 }, [iron(3)]);
  placePipe({ x: 0, y: 0, z: 0 }, "ipipe:extract_pipe");
  placePipe({ x: 1, y: 0, z: 0 });
  placePipe({ x: 2, y: 0, z: 0 }, "ipipe:insert_pipe");
  const dst = chest({ x: 3, y: 0, z: 0 });

  cycles(30);

  assertEqual(countIn(dst, "minecraft:iron_ingot"), 3, "終端チェスト");
  assertEqual(countIn(src, "minecraft:iron_ingot"), 0, "始点チェスト");
});

test("かまどへは燃料は燃料スロット、それ以外は材料スロットへ入る", () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:insert_pipe");
  const furnace = dimension().placeContainer({ x: 1, y: 0, z: 0 }, "minecraft:furnace", 3);
  const furnaceContainer = furnace.getComponent("minecraft:inventory").container;

  pipeBuffer(loc).setItem(0, new ItemStack("minecraft:coal", 1));
  runCycle();
  assertEqual(furnaceContainer.getItem(1)?.typeId, "minecraft:coal", "石炭は燃料スロット");

  pipeBuffer(loc).setItem(0, new ItemStack("minecraft:raw_iron", 1));
  runCycle();
  assertEqual(furnaceContainer.getItem(0)?.typeId, "minecraft:raw_iron", "鉱石は材料スロット");
});

test("かまどからは完成品スロットだけを吸い出す", () => {
  const furnace = dimension().placeContainer({ x: -1, y: 0, z: 0 }, "minecraft:furnace", 3);
  const furnaceContainer = furnace.getComponent("minecraft:inventory").container;
  furnaceContainer.setItem(0, new ItemStack("minecraft:raw_iron", 5)); // 材料
  furnaceContainer.setItem(1, new ItemStack("minecraft:coal", 5)); // 燃料
  furnaceContainer.setItem(2, new ItemStack("minecraft:iron_ingot", 2)); // 完成品

  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:extract_pipe");
  placePipe({ x: 1, y: 0, z: 0 });

  cycles(6);

  assertEqual(furnaceContainer.getItem(2), undefined, "完成品は吸い出される");
  assertEqual(furnaceContainer.getItem(0)?.amount, 5, "材料には手を出さない");
  assertEqual(furnaceContainer.getItem(1)?.amount, 5, "燃料にも手を出さない");
});

test("樽・ホッパー・ドロッパーも普通のコンテナとして扱う", () => {
  const barrel = dimension().placeContainer({ x: -1, y: 0, z: 0 }, "minecraft:barrel", 27);
  barrel.getComponent("minecraft:inventory").container.addItem(iron(1));
  placePipe({ x: 0, y: 0, z: 0 }, "ipipe:extract_pipe");
  placePipe({ x: 1, y: 0, z: 0 }, "ipipe:insert_pipe");
  const hopper = dimension().placeContainer({ x: 2, y: 0, z: 0 }, "minecraft:hopper", 5);

  cycles(6);

  assertEqual(
    countIn(hopper.getComponent("minecraft:inventory").container, "minecraft:iron_ingot"),
    1,
    "樽 → 搬出 → 搬入 → ホッパー"
  );
});

test("出口が無いとバッファに留まり、消えない", () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc);
  pipeBuffer(loc).setItem(0, iron(1));

  cycles(5);

  assertEqual(countIn(pipeBuffer(loc), "minecraft:iron_ingot"), 1, "詰まってもバッファに残る");
});

test("レッドストーン信号が入っている間は搬送が止まり、切れると再開する", () => {
  chest({ x: 0, y: 0, z: 0 }, [iron(2)]);
  const pipe = placePipe({ x: 1, y: 0, z: 0 });
  const dst = chest({ x: 2, y: 0, z: 0 });

  pipe.setRedstonePower(15);
  cycles(6);
  assertEqual(countIn(dst, "minecraft:iron_ingot"), 0, "ON の間は動かない");

  pipe.setRedstonePower(0);
  cycles(6);
  assertEqual(countIn(dst, "minecraft:iron_ingot"), 2, "OFF に戻ると再開する");
});

test("荷物を持っているパイプへは押し出さない", () => {
  const a = { x: 0, y: 0, z: 0 };
  const b = { x: 1, y: 0, z: 0 };
  placePipe(a);
  placePipe(b);
  pipeBuffer(a).setItem(0, iron(1));
  pipeBuffer(b).setItem(0, gold(1));

  cycles(3);
  assertEqual(countIn(pipeBuffer(a), "minecraft:iron_ingot"), 1, "満杯の隣へは渡さない");

  pipeBuffer(b).setItem(0, undefined);
  cycles(2);
  assertEqual(countIn(pipeBuffer(b), "minecraft:iron_ingot"), 1, "空いたら渡す");
});

test("破壊するとバッファの中身がその場に落ちる", () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc);
  pipeBuffer(loc).setItem(0, iron(1));

  teardown(dimension(), loc);

  assertEqual(dimension().spawnedItems.length, 1, "ドロップ数");
  assertEqual(dimension().spawnedItems[0].itemStack.typeId, "minecraft:iron_ingot", "ドロップ内容");
  assert(!registry.get(blockKey(DIM, loc)), "レジストリから消えている");
  assertEqual(allEntities().length, 0, "隠しエンティティも消えている");
});

test("爆発でもバッファの中身が落ちてレジストリから消える", () => {
  registerWorldEvents();
  const loc = { x: 0, y: 0, z: 0 };
  const pipe = placePipe(loc);
  pipeBuffer(loc).setItem(0, iron(1));

  world.afterEvents.blockExplode.emit({
    dimension: dimension(),
    block: pipe,
    explodedBlockPermutation: { type: { id: "ipipe:pipe" } },
  });

  assertEqual(dimension().spawnedItems.length, 1, "ドロップ数");
  assert(!registry.get(blockKey(DIM, loc)), "レジストリから消えている");
});

test("設置イベントで登録され、破壊イベントで後始末される", () => {
  registerWorldEvents();
  const loc = { x: 0, y: 0, z: 0 };
  const pipe = dimension().place(loc, "ipipe:pipe", { [HAS_ITEM]: false });

  world.afterEvents.playerPlaceBlock.emit({ block: pipe, player: makePlayer() });
  assert(registry.get(blockKey(DIM, loc)), "設置で登録される");
  assertEqual(allEntities().length, 1, "バッファエンティティが 1 体");

  pipeBuffer(loc).setItem(0, iron(1));
  world.afterEvents.playerBreakBlock.emit({
    block: pipe,
    dimension: dimension(),
    brokenBlockPermutation: { type: { id: "ipipe:pipe" } },
  });

  assert(!registry.get(blockKey(DIM, loc)), "破壊で登録が消える");
  assertEqual(dimension().spawnedItems.length, 1, "中身が落ちる");
  assertEqual(allEntities().length, 0, "隠しエンティティも消える");
});

test("右クリックはスニークしていないときだけ横取りする", () => {
  registerWorldEvents();
  const loc = { x: 0, y: 0, z: 0 };
  const pipe = placePipe(loc);
  const player = makePlayer();
  player.inventory.addItem(iron(2));

  const sneaking = { block: pipe, player: { ...player, isSneaking: true }, cancel: false };
  world.beforeEvents.playerInteractWithBlock.emit(sneaking);
  advanceTicks(2);
  assertEqual(sneaking.cancel, false, "スニーク中は素通し（ブロックを置ける）");
  assertEqual(countIn(pipeBuffer(loc), "minecraft:iron_ingot"), 0, "スニーク中は投入しない");

  const normal = { block: pipe, player, cancel: false };
  world.beforeEvents.playerInteractWithBlock.emit(normal);
  advanceTicks(2);
  assertEqual(normal.cancel, true, "通常の右クリックは横取りする");
  assertEqual(countIn(pipeBuffer(loc), "minecraft:iron_ingot"), 1, "1 個入る");
});

test("ワールド再読み込み後もレジストリから搬送を再開する", () => {
  chest({ x: 0, y: 0, z: 0 }, [iron(2)]);
  placePipe({ x: 1, y: 0, z: 0 });
  chest({ x: 2, y: 0, z: 0 });

  // 再読み込み＝メモリ上のインデックスを捨てて動的プロパティから作り直す
  const restored = registry.rebuildIndex();
  assertEqual(restored, 1, "復元されたパイプ数");

  cycles(4);
  const dst = dimension().getBlock({ x: 2, y: 0, z: 0 }).getComponent("minecraft:inventory").container;
  assertEqual(countIn(dst, "minecraft:iron_ingot"), 2, "再開して運びきる");
});

test("エンチャント等のアイテムデータは搬送後も保たれる", () => {
  const sword = new ItemStack("minecraft:diamond_sword", 1);
  sword.maxAmount = 1;
  sword.nameTag = "きんいろのつるぎ";
  sword.data = "sharpness:5|durability:120";

  chest({ x: 0, y: 0, z: 0 }, [sword]);
  placePipe({ x: 1, y: 0, z: 0 });
  const dst = chest({ x: 2, y: 0, z: 0 });

  cycles(4);

  const moved = dst.getItem(0);
  assert(moved, "下流に届いている");
  assertEqual(moved.nameTag, "きんいろのつるぎ", "カスタム名");
  assertEqual(moved.data, "sharpness:5|durability:120", "付随データ");
});

test("未ロードでもすぐには登録を消さず、10 回続けて失敗したら消す", () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc);
  dimension().unloaded.add("0,0,0");

  cycles(9);
  assert(registry.get(blockKey(DIM, loc)), "9 回目までは残る");

  cycles(1);
  assert(!registry.get(blockKey(DIM, loc)), "10 回目で消える");
});

test("設置の登録は冪等（同じ座標に二重登録しない）", () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc);
  ensureRegistered(dimension(), loc, "ipipe:pipe");

  assertEqual(allEntities().length, 1, "バッファエンティティの数");
});

test("右クリックでバッファへ 1 個入れ、もう一度で取り出せる", () => {
  const loc = { x: 0, y: 0, z: 0 };
  const pipe = placePipe(loc);
  const player = makePlayer();
  player.inventory.addItem(iron(3));

  handleInteract(player, pipe);
  assertEqual(countIn(pipeBuffer(loc), "minecraft:iron_ingot"), 1, "投入後のバッファ");
  assertEqual(countIn(player.inventory, "minecraft:iron_ingot"), 2, "手持ちが 1 減る");

  handleInteract(player, pipe);
  assertEqual(countIn(pipeBuffer(loc), "minecraft:iron_ingot"), 0, "取り出し後のバッファ");
  assertEqual(countIn(player.inventory, "minecraft:iron_ingot"), 3, "手持ちが戻る");
});

test("フィルターパイプはアイテムを持った右クリックで登録／解除できる", () => {
  const loc = { x: 0, y: 0, z: 0 };
  const pipe = placePipe(loc, "ipipe:filter_pipe");
  const carrier = carrierOf(registry.get(blockKey(DIM, loc)));
  const player = makePlayer();
  player.inventory.addItem(iron(1));

  handleInteract(player, pipe);
  assertEqual(getFilter(carrier).join(","), "minecraft:iron_ingot", "登録された");

  handleInteract(player, pipe);
  assertEqual(getFilter(carrier).length, 0, "解除された");
});

test("つながっている面にだけ接続ステートが立つ", () => {
  const loc = { x: 0, y: 0, z: 0 };
  const pipe = placePipe(loc);
  chest({ x: -1, y: 0, z: 0 }); // 西: チェスト
  placePipe({ x: 1, y: 0, z: 0 }); // 東: パイプ
  dimension().place({ x: 0, y: 1, z: 0 }, "minecraft:stone"); // 上: ただの石

  runCycle();

  assertEqual(pipe.permutation.getState(FACE_STATE.west), true, "西（チェスト）");
  assertEqual(pipe.permutation.getState(FACE_STATE.east), true, "東（パイプ）");
  assertEqual(pipe.permutation.getState(FACE_STATE.up), false, "上（石）");
  assertEqual(pipe.permutation.getState(FACE_STATE.north), false, "北（空気）");
});

test("隣のパイプを壊すと接続ステートが下りる", () => {
  registerWorldEvents();
  const loc = { x: 0, y: 0, z: 0 };
  const pipe = placePipe(loc);
  const neighborLoc = { x: 1, y: 0, z: 0 };
  const neighbor = placePipe(neighborLoc);

  runCycle();
  assertEqual(pipe.permutation.getState(FACE_STATE.east), true, "壊す前");

  dimension().place(neighborLoc, "minecraft:air");
  world.afterEvents.playerBreakBlock.emit({
    block: neighbor,
    dimension: dimension(),
    brokenBlockPermutation: { type: { id: "ipipe:pipe" } },
  });

  assertEqual(pipe.permutation.getState(FACE_STATE.east), false, "壊した直後に下りる");
});

test("フィルターのフォームで枠を押すと解除できる", async () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:filter_pipe");
  const carrier = carrierOf(registry.get(blockKey(DIM, loc)));
  setFilter(carrier, ["minecraft:iron_ingot", "minecraft:gold_ingot"]);

  const player = makePlayer();
  pendingSelections.push(0); // 枠1 を押す
  openFilterForm(player, carrier);
  await flush();

  assertEqual(getFilter(carrier).join(","), "minecraft:gold_ingot", "枠1 が解除される");
  assertEqual(shownForms.length, 1, "フォームは 1 回だけ開く");
});

test("フォームが UserBusy で閉じられたら開き直す", async () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:filter_pipe");
  const carrier = carrierOf(registry.get(blockKey(DIM, loc)));
  setFilter(carrier, ["minecraft:iron_ingot"]);

  const player = makePlayer();
  pendingSelections.push("busy", "busy", 0);
  openFilterForm(player, carrier);
  await advanceWithPromises(30);

  assertEqual(shownForms.length, 3, "2 回弾かれてから開けている");
  assertEqual(getFilter(carrier).length, 0, "開けたあとの操作は効く");
});

test("フォームを開いている間は多重に開かない", async () => {
  const loc = { x: 0, y: 0, z: 0 };
  placePipe(loc, "ipipe:filter_pipe");
  const carrier = carrierOf(registry.get(blockKey(DIM, loc)));

  const player = makePlayer();
  pendingSelections.push("busy");
  openFilterForm(player, carrier);
  openFilterForm(player, carrier); // 押しっぱなしで再入
  openFilterForm(player, carrier);
  await flush();

  assertEqual(shownForms.length, 1, "同時に開くのは 1 枚だけ");
});

// ---- 結果 -------------------------------------------------------------------

await runAll();

console.log("");
if (failures.length === 0) {
  console.log(`OK: ${passed} passed`);
} else {
  console.error(`${failures.length} failed / ${passed} passed`);
  for (const f of failures) console.error(`  - ${f.name}: ${f.error}`);
  process.exit(1);
}
