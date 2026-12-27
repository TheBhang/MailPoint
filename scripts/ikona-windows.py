"""Vyrobí src-tauri/icons/icon.ico. Windows kreslí ikonu přes celou plochu, okraj jako na Macu by ji zmenšil.
Potřebuje Pillow a obrázky z: npx tauri icon src-tauri/icons/icon-windows.svg -o SLOZKA -p 16,20,24,30,32,36,40,48,60,64,72,96,128,256 (totéž s icon-windows-small.svg)"""
import struct, sys
from pathlib import Path
big, small, out = map(Path, sys.argv[1:4])
# První velikost si bere běžící okno; 48 se na lištu zmenšuje beze zbytku.
sizes = [48, 16, 20, 24, 30, 32, 36, 40, 60, 64, 72, 96, 128, 256]
data = [((small if s < 48 else big) / f'{s}x{s}.png').read_bytes() for s in sizes]
at, head = 6 + 16 * len(sizes), struct.pack('<HHH', 0, 1, len(sizes))
for s, d in zip(sizes, data):
    head += struct.pack('<BBBBHHII', s % 256, s % 256, 0, 0, 1, 32, len(d), at); at += len(d)
out.write_bytes(head + b''.join(data))
