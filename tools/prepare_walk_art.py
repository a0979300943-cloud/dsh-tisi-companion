"""把散步立绘的原始奶油色底图制成透明贴纸。

原始图放在素材目录的 source/walk-1.png … walk-4.png，透明结果写到
同一素材目录的 walk-1.png … walk-4.png（运行时的 assets/）。
只处理素材，不会改画里的姿势、表情和原图已有的白色贴纸描边。
walk-2 原图没有白边，生成透明贴纸时补一圈与其余三张相近宽度的白边。
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage as nd


OUTLINE_RADII = {2: 12}


def prepare_image(source: Path) -> Image.Image:
    rgb_image = Image.open(source).convert("RGB")
    rgb = np.asarray(rgb_image, dtype=float)
    r, g, b = rgb.transpose(2, 0, 1)
    height, width = r.shape

    # 同 tools/art.py 的旧立绘算法：奶油底从四周连通，白色描边隔开底与人物。
    cream = (r > 218) & (g > 211) & (b > 187) & (r - b > 9)
    seeds = np.zeros_like(cream)
    seeds[:, 0] = seeds[:, -1] = True
    outside = nd.binary_propagation(seeds, mask=cream)

    # 乱翘的头发、腿之间也会露出同一块奶油底，但它们没有连到图的外缘。
    # 只补这几块完整、偏亮且没有皮肤的封闭区域；脸颊的浅色高光均值更暗，
    # 而杯子上方的蒸汽偏灰，两者都不会被选进来。
    labels, count = nd.label(cream & ~outside)
    slices = nd.find_objects(labels)
    sizes = np.bincount(labels.ravel())
    for label in range(1, count + 1):
        box = slices[label - 1]
        if box is None or sizes[label] < 100:
            continue
        component = labels[box] == label
        pixels = rgb[box][component]
        mean_r, mean_g, mean_b = pixels.mean(axis=0)
        if mean_g >= 245 and mean_r - mean_g <= 8 and mean_g - mean_b >= 11:
            seeds[box] |= component
    outside = nd.binary_propagation(seeds, mask=cream)
    foreground = ~outside

    # 原图的淡棕地面阴影不适合跟着透明桌宠一起走。只在脚底区域去掉这种
    # 亮度较低、偏暖的阴影像素；白描边、深色鞋袜和灰色动作线都不在此列。
    yy = np.arange(height)[:, None]
    bottom = yy >= int(height * 0.925)
    shadow = (
        bottom
        & (r >= 150) & (r <= 248)
        & (g >= 140) & (g <= 240)
        & (b >= 130) & (b <= 230)
        & (r - g >= 8) & (r - g <= 35)
        & (g - b >= 0) & (g - b <= 24)
    )
    # 阴影边缘还有一圈偏灰的柔边；只从已认出的阴影向外收，不碰灰色动作线。
    soft_edge = (
        bottom
        & (r >= 120) & (r <= 249) & (g >= 115) & (g <= 245) & (b >= 110) & (b <= 238)
    )
    shadow = nd.binary_propagation(shadow, mask=shadow | soft_edge)
    foreground &= ~shadow

    alpha = Image.fromarray(np.uint8(foreground) * 255).filter(ImageFilter.GaussianBlur(1.2))
    result = rgb_image.convert("RGBA")
    result.putalpha(alpha)
    return result


def default_output(root: Path) -> Path:
    return root / "pet" / "assets" if (root / "pet" / "assets").is_dir() else root / "assets"


def add_sticker_outline(image: Image.Image, radius: int) -> Image.Image:
    """给没有描边的透明贴纸补一圈柔和的白边。"""
    mask = np.asarray(image.getchannel("A")) > 128
    distance_from_figure = nd.distance_transform_edt(~mask)
    expanded = distance_from_figure <= radius
    outline_alpha = Image.fromarray(np.uint8(expanded) * 255).filter(ImageFilter.GaussianBlur(1.2))
    outline = Image.new("RGBA", image.size, (255, 255, 255, 0))
    outline.putalpha(outline_alpha)
    return Image.alpha_composite(outline, image)


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    output_dir = default_output(root)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=output_dir / "source")
    parser.add_argument("--output-dir", type=Path, default=output_dir)
    parser.add_argument("--only", type=int, choices=range(1, 5), help="只重做指定编号的散步立绘")
    args = parser.parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    for index in ([args.only] if args.only else range(1, 5)):
        source = args.source_dir / f"walk-{index}.png"
        target = args.output_dir / source.name
        result = prepare_image(source)
        if index in OUTLINE_RADII:
            result = add_sticker_outline(result, OUTLINE_RADII[index])
        result.save(target, optimize=True)
        print(f"{source.name}: {target} ({target.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
