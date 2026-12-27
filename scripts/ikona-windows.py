"""Nakreslí src-tauri/icons/icon.ico a tray.png: jen obrys obálky přes celou šířku, bez pozadí.
Každá velikost se kreslí zvlášť na celé pixely, aby byla na liště ostrá. Potřebuje Pillow.
Barva musí být vidět na světlé i tmavé liště, Windows ji podle motivu nemění."""
import io, struct, sys
from pathlib import Path
from PIL import Image, ImageDraw
COLOR = '#2F80ED'
# První velikost si bere běžící okno; 48 se na lištu zmenšuje beze zbytku.
SIZES = [48, 16, 20, 24, 30, 32, 36, 40, 60, 64, 72, 96, 128, 256]

def draw(s, color=COLOR, tall=.92):
    k = 16
    w, h = max(2, round(s * .105)), round(s * tall)
    h -= (s - h) % 2
    top, r = (s - h) // 2, s * .25
    im = Image.new('L', (s * k, s * k)); d = ImageDraw.Draw(im)
    d.rounded_rectangle((0, top * k, s * k - 1, (top + h) * k - 1), r * k, fill=255)
    d.rounded_rectangle((w * k, (top + w) * k, (s - w) * k - 1, (top + h - w) * k - 1), max(0, r - w) * k, fill=0)
    # Chlopeň vychází ze středu tahu v rozích.
    c = r - (r - w / 2) * .7071
    pts = [(c, top + c), (s / 2, top + h * .6), (s - c, top + c)]
    d.line([(x * k, y * k) for x, y in pts], fill=255, width=w * k, joint='curve')
    for x, y in pts: d.ellipse(((x - w / 2) * k, (y - w / 2) * k, (x + w / 2) * k, (y + w / 2) * k), fill=255)
    out = Image.new('RGBA', (s, s), color); out.putalpha(im.resize((s, s), Image.BOX))
    return out

if __name__ == '__main__':
    icons = Path(__file__).parent.parent / 'src-tauri/icons'
    # icon.ico je jen v souboru programu, na liště ho za běhu nahradí bílá nebo černá.
    for name, color in (('icon', COLOR), ('obrys-bily', '#FFFFFF'), ('obrys-cerny', '#000000')):
        data = []
        for s in SIZES: b = io.BytesIO(); draw(s, color).save(b, 'PNG'); data.append(b.getvalue())
        at, head = 6 + 16 * len(SIZES), struct.pack('<HHH', 0, 1, len(SIZES))
        for s, d in zip(SIZES, data): head += struct.pack('<BBBBHHII', s % 256, s % 256, 0, 0, 1, 32, len(d), at); at += len(d)
        (icons / f'{name}.ico').write_bytes(head + b''.join(data))
    for name, color in (('tray', COLOR), ('tray-bila', '#FFFFFF'), ('tray-cerna', '#000000')): draw(32, color).save(icons / f'{name}.png')
