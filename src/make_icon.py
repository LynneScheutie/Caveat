#!/usr/bin/env python3
"""生成应用图标：深色底 + K 线 + 均线，4096px 超采样后缩到 1024。"""
import os
import sys
from PIL import Image, ImageDraw, ImageFilter

S = 4096
OUT = sys.argv[1] if len(sys.argv) > 1 else "build/icon_1024.png"


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

# 背景渐变（1 像素宽竖向渐变再拉伸，避免逐像素循环过慢）
top = (26, 32, 42)
bottom = (10, 13, 17)
grad = Image.new("RGB", (1, S))
for y in range(S):
    grad.putpixel((0, y), lerp(top, bottom, y / (S - 1)))
bg = grad.resize((S, S)).convert("RGBA")

# 圆角蒙版（接近 macOS squircle 的圆角比例）
radius = int(S * 0.2355)
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=255)
img.paste(bg, (0, 0), mask)

d = ImageDraw.Draw(img)

# 顶部微光
glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse([-S * 0.3, -S * 0.75, S * 1.3, S * 0.42], fill=(90, 140, 210, 46))
glow = glow.filter(ImageFilter.GaussianBlur(S * 0.06))
img.alpha_composite(Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))

# 内描边
d.rounded_rectangle([6, 6, S - 7, S - 7], radius=radius - 4,
                    outline=(255, 255, 255, 26), width=int(S * 0.006))

# K 线：4 根，红涨绿跌
red = (229, 72, 77)
green = (47, 163, 107)
bars = [
    # (中心x, 开, 收, 高, 低)
    (0.255, 0.68, 0.58, 0.53, 0.73),
    (0.395, 0.58, 0.62, 0.51, 0.67),
    (0.535, 0.62, 0.47, 0.42, 0.66),
    (0.675, 0.47, 0.35, 0.30, 0.50),
]
body_w = int(S * 0.086)
wick_w = int(S * 0.017)
for cx, o, c, h, l in bars:
    x = int(S * cx)
    up = c < o  # 收高（y 更小）= 涨 = 红
    color = red if up else green
    d.line([(x, int(S * h)), (x, int(S * l))], fill=color, width=wick_w)
    top, bot = int(S * min(o, c)), int(S * max(o, c))
    d.rounded_rectangle([x - body_w // 2, top, x + body_w // 2, bot],
                        radius=int(S * 0.014), fill=color)

# 均线（金色）上扬，止于最后一根 K 线上方
pts = []
for i in range(0, 61):
    t = i / 60
    x = S * (0.20 + 0.50 * t)
    y = S * (0.70 - 0.33 * t - 0.03 * (t * (1 - t)) * 4)
    pts.append((x, y))
d.line(pts, fill=(231, 193, 74), width=int(S * 0.022), joint="curve")
ex, ey = pts[-1]
r = int(S * 0.020)
d.ellipse([ex - r, ey - r, ex + r, ey + r], fill=(255, 255, 255, 240))

out = img.resize((1024, 1024), Image.LANCZOS)
os.makedirs(os.path.dirname(OUT) or ".", exist_ok=True)
out.save(OUT, "PNG")
print(f"icon written: {OUT}")
