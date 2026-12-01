from pathlib import Path
import json, re, hashlib, subprocess, sys
from pypdf import PdfReader
from PIL import Image, ImageDraw
BASE = Path(__file__).resolve().parents[2]
TMP = Path(__file__).parent / 'level2'
FINAL = '--final' in sys.argv
audit = json.loads((TMP / ('final-assembly.json' if FINAL else 'draft-assembly.json')).read_text())
pdf = Path(audit['pdf'])
reader = PdfReader(pdf)
texts = [p.extract_text() or '' for p in reader.pages]
compact = re.sub(r'\s+', '', '\n'.join(texts))
source = BASE / 'Zentricanalytics.com/docs/engineering/missions/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS'
records = json.loads((source / 'file-changes.json').read_text())
missing = [r['filePath'] for r in records if re.sub(r'\s+', '', r['filePath']) not in compact]
assert not missing, missing
for phrase in ['3,339', '85 PostgreSQL', '2026-2035', 'ODR-007', 'L2-BR-011', 'Level 2B', 'Level 2C']:
    assert re.sub(r'\s+', '', phrase) in compact, phrase
embedded = {name: values[0] for name, values in reader.attachments.items()}
assert len(embedded) == len(audit['sourceFiles'])
prefix = 'docs/engineering/missions/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/'
expected = subprocess.check_output(['git', 'ls-files', '-z', '--', prefix], cwd=BASE / 'Zentricanalytics.com').decode().split('\x00')
expected = [p[len(prefix):] for p in expected if p]
assert set(expected).issubset(embedded), sorted(set(expected) - set(embedded))
for f in audit['sourceFiles']:
    assert hashlib.sha256(embedded[f['name']]).hexdigest() == f['sha256'], f['name']
marks = []
def walk(items):
    for item in items:
        if isinstance(item, list):
            walk(item)
        else:
            marks.append({'title': str(item.title), 'page': reader.get_destination_page_number(item) + 1})
walk(reader.outline)
assert len(marks) >= len(records) + 22 + 21
replacement = [i + 1 for i, s in enumerate(texts) if '\ufffd' in s]
assert not replacement, replacement
short = [{'page': i + 1, 'chars': len(s.strip())} for i, s in enumerate(texts) if len(s.strip()) < 120]
selected = {1, 2, 3, len(texts)}
for m in marks:
    if re.match(r'^[A-M]\. ', m['title']) or m['title'].startswith(('A1 -', 'B3 -', 'C3 -', 'F2 -', 'H2 -', 'Departments -', 'Positions -', 'Recruitment stages -', 'Security -', '001 -', '062 -', '120 -', '227 -')):
        selected.add(m['page'])
poppler = Path('C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/native/poppler/Library/bin/pdftoppm.exe')
rendered = []
edition = 'final' if FINAL else 'draft'
for page in sorted(selected):
    prefix = TMP / f'{edition}-page-{page:04d}'
    subprocess.run([str(poppler), '-f', str(page), '-l', str(page), '-singlefile', '-r', '90', '-png', str(pdf), str(prefix)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    rendered.append((page, Path(str(prefix) + '.png')))
for start in range(0, len(rendered), 9):
    sheet = Image.new('RGB', (930, 1395), '#dce3e8')
    draw = ImageDraw.Draw(sheet)
    for j, (page, image) in enumerate(rendered[start:start + 9]):
        im = Image.open(image).convert('RGB')
        im.thumbnail((300, 430))
        x, y = j % 3 * 310 + (310 - im.width) // 2, j // 3 * 465 + 24
        sheet.paste(im, (x, y))
        draw.text((j % 3 * 310 + 10, j // 3 * 465 + 5), f'Page {page}', fill='#152a43')
    sheet.save(TMP / f'{edition}-qa-sheet-{start // 9 + 1}.png')
result = {'pdf': str(pdf), 'pages': len(texts), 'bookmarks': len(marks), 'embeddedFiles': len(embedded), 'allAttachmentHashesMatch': True, 'allFileIdentitiesPresent': True, 'fileRecords': len(records), 'veryShortPages': short, 'replacementGlyphPages': replacement, 'renderedPages': sorted(selected), 'sheets': (len(rendered) + 8) // 9, 'bytes': pdf.stat().st_size, 'sha256': hashlib.sha256(pdf.read_bytes()).hexdigest(), 'sourceSnapshot': audit['sourceSnapshot'], 'visualReview': 'Pending model inspection of rendered PNG sheets'}
(TMP / f'{edition}-validation.json').write_text(json.dumps(result, indent=2))
(TMP / f'{edition}-bookmarks.json').write_text(json.dumps(marks, indent=2))
print(json.dumps(result, indent=2))
