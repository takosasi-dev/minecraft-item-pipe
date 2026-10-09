# -*- coding: utf-8 -*-
"""
アイテム輸送パイプアドオン — テクスチャ生成スクリプト

外部素材を一切使わずに、16x16 のブロックテクスチャ・透明エンティティテクスチャ・
pack_icon をプログラム的に生成する。バニラのテクスチャはコピーしていない。

使い方:
    python tools/generate_textures.py

依存: Pillow
"""

import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BP = os.path.join(ROOT, "ItemPipeBP")
RP = os.path.join(ROOT, "ItemPipeRP")
BLOCK_DIR = os.path.join(RP, "textures", "blocks")
ENTITY_DIR = os.path.join(RP, "textures", "entity")

S = 16  # テクスチャ1辺

# ---- パレット ---------------------------------------------------------------
#
# 透明ガラス主体。ブロックの render_method は "blend" なので、
# アルファをそのまま透過度として使える。
# ジオメトリの UV は「外周を含む 16x16 全体＝コア」「内側 6x6 の無地部分＝腕」
# の 2 通りで参照されるので、内側は極力ムラのない地にしておく。

GLASS = (176, 226, 236, 96)  # 地のガラス（かなり透ける）
GLASS_EDGE = (208, 240, 248, 150)  # ガラスのハイライト
FRAME = (128, 140, 148, 235)  # 継ぎ目の金属枠
FRAME_L = (198, 208, 214, 235)
GLOW = (255, 206, 116, 210)
GLOW_CORE = (255, 244, 208, 235)
GOLD = (226, 176, 66, 230)
TEAL = (96, 206, 198, 230)
ORANGE = (238, 146, 54, 235)
LIME = (126, 214, 74, 235)
CLEAR = (0, 0, 0, 0)


def new(fill=CLEAR):
    return Image.new("RGBA", (S, S), fill)


def base_plate():
    """ガラスの地。中央 6x6（[5,5]-[10,10]）は腕が使うので無地のまま残す。"""
    img = new(GLASS)
    d = ImageDraw.Draw(img)
    # 外周の金属枠（コア面だけに出る。腕の UV はここを含まない）
    d.rectangle([0, 0, S - 1, S - 1], outline=FRAME)
    d.rectangle([1, 1, S - 2, S - 2], outline=GLASS_EDGE)
    # 四隅のリベット
    for (x, y) in ((2, 2), (13, 2), (2, 13), (13, 13)):
        d.point((x, y), fill=FRAME_L)
    # ガラスらしい斜めの映り込み（内側の無地は避ける）
    for i in range(3, 12):
        if 5 <= i <= 10:
            continue
        d.point((i, i), fill=GLASS_EDGE)
    return img, d


def core_mark(d, on):
    """コアの中身。荷物があるときだけ光って見える。"""
    if on:
        d.rectangle([5, 5, 10, 10], fill=GLOW)
        d.rectangle([6, 6, 9, 9], fill=GLOW_CORE)
    else:
        d.rectangle([6, 6, 9, 9], fill=GLASS_EDGE)


def pipe(on=False):
    img, d = base_plate()
    core_mark(d, on)
    return img


def branch_pipe(on=False):
    img, d = base_plate()
    # 分岐を示す金色の帯（枠の内側。腕の UV には入らない位置）
    d.rectangle([3, 1, 12, 2], fill=GOLD)
    d.rectangle([3, 13, 12, 14], fill=GOLD)
    core_mark(d, on)
    return img


def filter_pipe(on=False):
    img, d = base_plate()
    # コンパレーター由来のティール色の目盛り（フィルター＝中身を読む機構）
    for x in (3, 7, 11):
        d.rectangle([x, 1, x + 1, 3], fill=TEAL)
    d.rectangle([1, 12, 14, 13], fill=TEAL)
    core_mark(d, on)
    return img


def extract_pipe(on=False):
    """搬出パイプ。コンテナから吸い出す側なのでオレンジ（染料の色に合わせる）。"""
    img, d = base_plate()
    d.rectangle([1, 1, 14, 2], fill=ORANGE)
    d.rectangle([1, 13, 14, 14], fill=ORANGE)
    # 外向きの三角＝出ていく向き
    d.polygon([(3, 5), (3, 10), (1, 7)], fill=ORANGE)
    d.polygon([(12, 5), (12, 10), (14, 7)], fill=ORANGE)
    core_mark(d, on)
    return img


def insert_pipe(on=False):
    """搬入パイプ。コンテナへ押し込む側なのでライム（染料の色に合わせる）。"""
    img, d = base_plate()
    d.rectangle([1, 1, 14, 2], fill=LIME)
    d.rectangle([1, 13, 14, 14], fill=LIME)
    # 内向きの三角＝入っていく向き
    d.polygon([(1, 5), (1, 10), (3, 7)], fill=LIME)
    d.polygon([(14, 5), (14, 10), (12, 7)], fill=LIME)
    core_mark(d, on)
    return img


def blank():
    """隠しエンティティ用の完全透明テクスチャ。"""
    return new()


def pack_icon():
    size = 128
    img = Image.new("RGBA", (size, size), (32, 38, 44, 255))
    d = ImageDraw.Draw(img)
    opaque_glass = (150, 206, 220, 255)
    opaque_edge = (206, 238, 246, 255)
    frame = (128, 140, 148, 255)
    # 左右に伸びる細い管
    d.rectangle([0, 54, size - 1, 73], fill=frame)
    d.rectangle([0, 57, size - 1, 70], fill=opaque_glass)
    d.rectangle([0, 58, size - 1, 60], fill=opaque_edge)
    # 中央のコア（少し太い）
    d.rectangle([48, 44, 79, 83], fill=opaque_glass, outline=frame)
    d.rectangle([56, 52, 71, 75], fill=(255, 206, 116, 255))
    d.rectangle([59, 56, 68, 71], fill=(255, 244, 208, 255))
    # 流れているアイテムを示す粒
    for x in (14, 98):
        d.rectangle([x, 58, x + 11, 69], fill=(226, 176, 66, 255))
    return img


def save(img, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path)
    return path


def main():
    written = []
    for name, fn in (
        ("ipipe_pipe", pipe),
        ("ipipe_branch_pipe", branch_pipe),
        ("ipipe_filter_pipe", filter_pipe),
        ("ipipe_extract_pipe", extract_pipe),
        ("ipipe_insert_pipe", insert_pipe),
    ):
        written.append(save(fn(False), os.path.join(BLOCK_DIR, name + ".png")))
        written.append(save(fn(True), os.path.join(BLOCK_DIR, name + "_on.png")))

    written.append(save(blank(), os.path.join(ENTITY_DIR, "ipipe_blank.png")))

    icon = pack_icon()
    written.append(save(icon, os.path.join(BP, "pack_icon.png")))
    written.append(save(icon, os.path.join(RP, "pack_icon.png")))

    for path in written:
        print("wrote", os.path.relpath(path, ROOT))


if __name__ == "__main__":
    main()
