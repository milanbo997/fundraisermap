# Draws the app icon: the dotted ring of the "Knecht" mark, light on a very dark rounded square.
#   python3 tools/build-icon.py      -> build/icon.png (1024 px; electron-builder makes .ico and .icns
#                                        from it) and src/renderer/icon.png (256 px, window icon)
# The small symbol next to the clock (TRAY_ICON in src/main/auto-setup.cjs) is the same picture at 32 px.
from PIL import Image, ImageDraw

INK, PAPER = (35, 31, 30, 255), (244, 243, 240, 255)
N, K = 1024, 4                      # size, supersampling
S = N * K
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
m = int(S * 0.06)                   # a little air around the square, as the systems expect
d.rounded_rectangle([m, m, S - m, S - m], radius=int(S * 0.21), fill=INK)
r, w = S * 0.255, S * 0.096         # ring: radius of the middle line, thickness
dashes, share = 9, 0.57             # nine dashes, each this share of its slice
for i in range(dashes):
    a0 = -90 + i * 360 / dashes
    d.arc([S / 2 - r - w / 2, S / 2 - r - w / 2, S / 2 + r + w / 2, S / 2 + r + w / 2], a0, a0 + 360 / dashes * share, fill=PAPER, width=int(w))
big = img.resize((N, N), Image.LANCZOS)
big.save('build/icon.png')
big.resize((256, 256), Image.LANCZOS).save('src/renderer/icon.png')
print('build/icon.png, src/renderer/icon.png')
