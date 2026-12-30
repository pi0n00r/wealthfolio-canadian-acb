"""Deterministic installable ZIP using only the Python standard library."""
import json, zipfile
from pathlib import Path
root=Path(__file__).resolve().parents[1]
pkg=json.loads((root/'package.json').read_text())
out=root/'dist'/f"{pkg['name']}-{pkg['version']}.zip"
for old in (root/'dist').glob('*.zip'): old.unlink()
with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:
    for name in ['manifest.json','dist/addon.js','README.md','OPERATIONS.md','LICENSE']:
        info=zipfile.ZipInfo(name,(2026,1,1,0,0,0));info.external_attr=0o100644<<16
        info.compress_type=zipfile.ZIP_DEFLATED
        z.writestr(info,(root/name).read_bytes())
print(out.name)
