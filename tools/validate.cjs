/**
 * パックの静的チェック（ビルド前に流す）。
 *
 *   node tools/validate.js
 *
 * 確認すること:
 *   1. すべての JSON がパースできる
 *   2. ブロックが参照しているテクスチャ名が terrain_texture.json に存在する
 *   3. テクスチャ定義が指す PNG が実在する
 *   4. ブロック／エンティティの表示名キーが ja_JP.lang と en_US.lang の両方にある
 *   5. スクリプトに登録したカスタムコンポーネント名と
 *      ブロック JSON の minecraft:custom_components が一致している
 *   6. ブロックが参照しているジオメトリ identifier が RP のモデルに存在する
 *   7. BP のエンティティに対応する RP のクライアントエンティティがある
 *   8. スクリプトが lang に無い翻訳キーを使っていない
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const BP = path.join(ROOT, "ItemPipeBP");
const RP = path.join(ROOT, "ItemPipeRP");

const problems = [];
const fail = (msg) => problems.push(msg);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    fail(`JSON parse error: ${path.relative(ROOT, file)} — ${e.message}`);
    return undefined;
  }
}

function walk(dir, onFile) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      walk(full, onFile);
    } else {
      onFile(full);
    }
  }
}

function listJson(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
}

// ---- 1. 全 JSON のパース ----------------------------------------------------

let jsonCount = 0;
for (const base of [BP, RP]) {
  walk(base, (file) => {
    if (!file.endsWith(".json")) return;
    jsonCount += 1;
    readJson(file);
  });
}

// ---- 2/3. テクスチャ参照 ----------------------------------------------------

const terrain = readJson(path.join(RP, "textures", "terrain_texture.json"))?.texture_data ?? {};

function collectKeyed(node, key, out) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const v of node) collectKeyed(v, key, out);
    return;
  }
  for (const [k, value] of Object.entries(node)) {
    if (k === key && typeof value === "string") out.add(value);
    else collectKeyed(value, key, out);
  }
}

for (const file of listJson(path.join(BP, "blocks"))) {
  const json = readJson(path.join(BP, "blocks", file));
  if (!json) continue;
  const refs = new Set();
  collectKeyed(json, "texture", refs);
  for (const ref of refs) {
    if (!terrain[ref]) fail(`blocks/${file}: terrain_texture に "${ref}" が無い`);
  }
}

for (const [name, def] of Object.entries(terrain)) {
  const rel = typeof def.textures === "string" ? def.textures : undefined;
  if (!rel) continue;
  if (!fs.existsSync(path.join(RP, rel + ".png"))) {
    fail(`テクスチャ定義 "${name}" が指す ${rel}.png が無い`);
  }
}

// ---- 4. 表示名の翻訳キー ----------------------------------------------------

function langKeys(file) {
  const keys = new Set();
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const at = line.indexOf("=");
    if (at > 0 && !line.startsWith("#")) keys.add(line.slice(0, at).trim());
  }
  return keys;
}

const ja = langKeys(path.join(RP, "texts", "ja_JP.lang"));
const en = langKeys(path.join(RP, "texts", "en_US.lang"));

function requireKey(key, where) {
  if (!ja.has(key)) fail(`ja_JP.lang に ${key} が無い（${where}）`);
  if (!en.has(key)) fail(`en_US.lang に ${key} が無い（${where}）`);
}

for (const file of listJson(path.join(BP, "blocks"))) {
  const json = readJson(path.join(BP, "blocks", file));
  const key = json?.["minecraft:block"]?.components?.["minecraft:display_name"];
  if (typeof key === "string") requireKey(key, `blocks/${file}`);
}

// ---- 5. カスタムコンポーネントの登録漏れ ------------------------------------

const scriptDir = path.join(BP, "scripts");
const mainJs = fs.readFileSync(path.join(scriptDir, "main.js"), "utf8");
const registered = new Set(
  [...mainJs.matchAll(/registerCustomComponent\(\s*"([^"]+)"/g)].map((m) => m[1])
);

for (const file of listJson(path.join(BP, "blocks"))) {
  const json = readJson(path.join(BP, "blocks", file));
  const components = json?.["minecraft:block"]?.components ?? {};

  // 旧形式の配列宣言は format_version 1.21.90 以降のスキーマから削除されている。
  // 残っているとブロックごと読み込みに失敗し、クリエイティブにも /give にも出てこなくなる。
  if (components["minecraft:custom_components"]) {
    fail(`blocks/${file}: 旧形式の minecraft:custom_components が残っている（components に直接 id を書く）`);
  }

  // このアドオンはブロック側をスクリプトに依存させない方針だが、
  // 直接形式で宣言した場合は main.js への登録が要る。
  for (const name of Object.keys(components)) {
    if (!name.startsWith("ipipe:")) continue;
    if (!registered.has(name)) fail(`blocks/${file}: "${name}" が main.js で登録されていない`);
  }

  // material_instances の ambient_occlusion は bool ではなく数値（0 で無効）。
  // false を渡すと invalid numeric value でこれもブロックごと失敗する。
  const instances = { ...components["minecraft:material_instances"] };
  for (const perm of json?.["minecraft:block"]?.permutations ?? []) {
    Object.assign(instances, perm?.components?.["minecraft:material_instances"] ?? {});
  }
  for (const [face, def] of Object.entries(instances)) {
    if (def && typeof def.ambient_occlusion === "boolean") {
      fail(`blocks/${file}: material_instances "${face}" の ambient_occlusion は数値で書く（0/1）`);
    }
  }

  // geometry と material_instances は両方必須（片方だけだと読み込みに失敗する）。
  if (!components["minecraft:geometry"] || !components["minecraft:material_instances"]) {
    fail(`blocks/${file}: minecraft:geometry と minecraft:material_instances は両方必要`);
  }

  // redstone_producer と redstone_consumer は同居できない。
  if (components["minecraft:redstone_producer"] && components["minecraft:redstone_consumer"]) {
    fail(`blocks/${file}: redstone_producer と redstone_consumer は同居できない`);
  }

  // redstone_consumer はパーミュテーションに置けない。
  for (const perm of json?.["minecraft:block"]?.permutations ?? []) {
    if (perm?.components?.["minecraft:redstone_consumer"]) {
      fail(`blocks/${file}: redstone_consumer は permutations に置けない（base components に書く）`);
    }
  }
}

// ---- 6. ジオメトリ identifier ------------------------------------------------

const geometries = new Set();
/** geometry identifier → ボーン名の集合 */
const geometryBones = new Map();
walk(path.join(RP, "models"), (file) => {
  if (!file.endsWith(".json")) return;
  const json = readJson(file);
  for (const geo of json?.["minecraft:geometry"] ?? []) {
    const id = geo?.description?.identifier;
    if (typeof id !== "string") continue;
    geometries.add(id);
    geometryBones.set(id, new Set((geo.bones ?? []).map((b) => b.name)));
  }
});

for (const file of listJson(path.join(BP, "blocks"))) {
  const json = readJson(path.join(BP, "blocks", file));
  const block = json?.["minecraft:block"];
  const geometry = block?.components?.["minecraft:geometry"];
  const id = typeof geometry === "string" ? geometry : geometry?.identifier;
  if (typeof id !== "string") continue;
  if (!geometries.has(id) && !id.startsWith("minecraft:")) {
    fail(`blocks/${file}: ジオメトリ "${id}" が RP に無い`);
    continue;
  }

  const states = new Set(Object.keys(block?.description?.states ?? {}));
  const bones = geometryBones.get(id) ?? new Set();

  // bone_visibility のボーン名と、そこで参照しているステートの実在チェック。
  // どちらも間違えると「腕が出ない／常に出っぱなし」になるが、エラーにはならないので
  // 気づきにくい。
  for (const [bone, rule] of Object.entries(geometry?.bone_visibility ?? {})) {
    if (!bones.has(bone)) fail(`blocks/${file}: bone_visibility の "${bone}" がジオメトリに無い`);
    // 値は Molang 文字列か数値。true / false を書くと geometry ごと読み込みに失敗する
    // （常に見せたいボーンは書かなければよい）。
    if (typeof rule === "boolean") {
      fail(`blocks/${file}: bone_visibility の "${bone}" が bool。Molang 文字列か数値で書く`);
      continue;
    }
    if (typeof rule !== "string") continue;
    for (const m of rule.matchAll(/block_state\(\s*'([^']+)'\s*\)/g)) {
      if (!states.has(m[1])) fail(`blocks/${file}: bone_visibility が未宣言のステート "${m[1]}" を見ている`);
    }
  }

  // permutations の condition も同様。
  for (const perm of block?.permutations ?? []) {
    for (const m of String(perm?.condition ?? "").matchAll(/block_state\(\s*'([^']+)'\s*\)/g)) {
      if (!states.has(m[1])) fail(`blocks/${file}: permutation が未宣言のステート "${m[1]}" を見ている`);
    }
  }
}

// ---- 7. エンティティの BP/RP 対応 -------------------------------------------

const clientEntities = new Set();
walk(path.join(RP, "entity"), (file) => {
  if (!file.endsWith(".json")) return;
  const json = readJson(file);
  const id = json?.["minecraft:client_entity"]?.description?.identifier;
  if (typeof id === "string") clientEntities.add(id);
  const geo = json?.["minecraft:client_entity"]?.description?.geometry?.default;
  if (typeof geo === "string" && !geometries.has(geo)) {
    fail(`entity/${path.basename(file)}: ジオメトリ "${geo}" が RP に無い`);
  }
  const tex = json?.["minecraft:client_entity"]?.description?.textures?.default;
  if (typeof tex === "string" && !fs.existsSync(path.join(RP, tex + ".png"))) {
    fail(`entity/${path.basename(file)}: ${tex}.png が無い`);
  }
});

for (const file of listJson(path.join(BP, "entities"))) {
  const json = readJson(path.join(BP, "entities", file));
  const id = json?.["minecraft:entity"]?.description?.identifier;
  if (typeof id !== "string") continue;
  if (!clientEntities.has(id)) fail(`entities/${file}: RP に "${id}" のクライアント定義が無い`);
  requireKey(`entity.${id}.name`, `entities/${file}`);
  if (json?.["minecraft:entity"]?.components?.["minecraft:interact"]) {
    fail(`entities/${file}: minecraft:interact があるとプレイヤーがバッファに触れてしまう`);
  }
}

// ---- 8. スクリプトが使う翻訳キー --------------------------------------------

const usedKeys = new Set();
walk(scriptDir, (file) => {
  if (!file.endsWith(".js")) return;
  const src = fs.readFileSync(file, "utf8");
  for (const m of src.matchAll(/translate:\s*"([^"]+)"/g)) usedKeys.add(m[1]);
});
for (const key of usedKeys) requireKey(key, "scripts");

// ---- 結果 -------------------------------------------------------------------

console.log(`checked ${jsonCount} json files`);
if (problems.length === 0) {
  console.log("OK: 静的チェックはすべて通過");
} else {
  for (const p of problems) console.error("  x " + p);
  console.error(`${problems.length} problem(s)`);
  process.exit(1);
}
