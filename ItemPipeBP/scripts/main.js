/**
 * アイテム輸送パイプアドオン — エントリポイント
 *
 * 使用API: @minecraft/server 2.0.0 / @minecraft/server-ui 2.0.0（いずれも安定版）
 * 名前空間: すべて `ipipe:`
 *
 *   ipipe:pipe         通常パイプ         … pipes.js + transport.js
 *   ipipe:branch_pipe  分岐パイプ         … 通常パイプと同一ロジック（見た目と識別子だけ別）
 *   ipipe:filter_pipe  フィルターパイプ   … 吸い出しにホワイトリスト条件が付くだけ
 *
 * タイマーはワールド全体で 1 本だけ（system.runInterval, 8 tick）。
 * パイプごとの個別タイマーは持たない。座標はワールド動的プロパティに永続化してあるので、
 * ワールドを再読み込みしても起動時にレジストリを読み直すだけで搬送が再開する。
 *
 * ブロック側はスクリプトに一切依存しない（`minecraft:custom_components` を使わない）。
 * 設置・破壊・右クリックはすべてワールドイベントで拾う。理由は pipes.js の先頭コメント参照。
 * 動いているかどうかは `/scriptevent ipipe:status` で確認できる。
 */

import { world, system } from "@minecraft/server";
import { registerWorldEvents } from "./pipes.js";
import { runCycle, CYCLE_TICKS } from "./transport.js";
import { rebuildIndex, size } from "./registry.js";

let cycleHandle;

function boot() {
  const count = rebuildIndex();
  registerWorldEvents();
  cycleHandle = system.runInterval(runCycle, CYCLE_TICKS);
  console.log(`[ipipe] started: ${count} pipe(s) restored (interval ${CYCLE_TICKS} ticks)`);
  return size();
}

// worldLoad が来ればそれで、来ない環境では次 tick で起動する（二重起動はしない）。
let booted = false;
function bootOnce() {
  if (booted) return;
  booted = true;
  try {
    boot();
  } catch (e) {
    console.error(`[ipipe] boot failed: ${e}`);
  }
}

world.afterEvents.worldLoad?.subscribe(bootOnce);
system.run(bootOnce);

export { cycleHandle };
