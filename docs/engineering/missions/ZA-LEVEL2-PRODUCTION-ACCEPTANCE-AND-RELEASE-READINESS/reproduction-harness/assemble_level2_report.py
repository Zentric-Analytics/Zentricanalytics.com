from pathlib import Path
import json, re, html, hashlib, subprocess, sys
from reportlab.platypus import BaseDocTemplate, PageTemplate, Frame, Paragraph, Spacer, PageBreak, Table, TableStyle
from reportlab.platypus.tableofcontents import TableOfContents
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from pypdf import PdfReader, PdfWriter

BASE = Path(__file__).resolve().parents[2]
ROOT = BASE / 'Zentricanalytics.com'
SOURCE = ROOT / 'docs/engineering/missions/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS'
if sys.platform == 'win32':
    SOURCE = Path('\\\\?\\' + str(SOURCE))
TMP = Path(__file__).parent / 'level2'
TMP.mkdir(parents=True, exist_ok=True)
FINAL = '--final' in sys.argv
OUT = BASE / 'output/pdf/Zentric-Analytics-Level-2-Complete-Report-and-Gates.pdf' if FINAL else TMP / 'Level-2-Review-Draft.pdf'
OUT.parent.mkdir(parents=True, exist_ok=True)
for name, file in [('Arial', 'arial.ttf'), ('Arial-Bold', 'arialbd.ttf'), ('Arial-Italic', 'ariali.ttf')]:
    pdfmetrics.registerFont(TTFont(name, str(Path('C:/Windows/Fonts') / file)))
pdfmetrics.registerFontFamily('Arial', normal='Arial', bold='Arial-Bold', italic='Arial-Italic', boldItalic='Arial-Bold')
NAVY = colors.HexColor('#152A43')
TEAL = colors.HexColor('#007C83')
GREY = colors.HexColor('#536579')
LIGHT = colors.HexColor('#EAF1F5')
W, H = 595.28, 841.89
LEFT, RIGHT, TOP, BOTTOM = 47, 47, 57, 48
WIDTH = W - LEFT - RIGHT
styles = getSampleStyleSheet()
styles.add(ParagraphStyle(name='BodyZA', fontName='Arial', fontSize=9.1, leading=13.1, textColor=NAVY, spaceAfter=7, splitLongWords=True))
styles.add(ParagraphStyle(name='SmallZA', parent=styles['BodyZA'], fontSize=8.15, leading=11.25, spaceAfter=4))
styles.add(ParagraphStyle(name='ChapterZA', parent=styles['BodyZA'], fontName='Arial-Bold', fontSize=21, leading=25, spaceAfter=17, keepWithNext=True))
styles.add(ParagraphStyle(name='SectionZA', parent=styles['BodyZA'], fontName='Arial-Bold', fontSize=12, leading=16, spaceBefore=10, spaceAfter=8, keepWithNext=True))
styles.add(ParagraphStyle(name='FileZA', parent=styles['BodyZA'], fontName='Arial-Bold', fontSize=9.5, leading=13, spaceBefore=13, spaceAfter=7, keepWithNext=True))
styles.add(ParagraphStyle(name='CoverZA', parent=styles['ChapterZA'], fontSize=31, leading=36))
styles.add(ParagraphStyle(name='TOC0ZA', parent=styles['BodyZA'], fontName='Arial-Bold', fontSize=10, leading=14, spaceBefore=8))
styles.add(ParagraphStyle(name='TOC1ZA', parent=styles['BodyZA'], fontSize=8.6, leading=12, leftIndent=14, firstLineIndent=0))
story, headings = [], []
def clean(value):
    return str(value).replace('\u2011', '-').replace('\u2013', '-').replace('\u2014', '-').replace('\u2212', '-').replace('\u00a0', ' ').replace('\x00', '[NUL]')
def esc(value):
    return html.escape(clean(value), quote=False)
def inline(value):
    value = clean(value)
    parts, pos = [], 0
    for m in re.finditer(r'\[([^\]]+)\]\((https?://[^)]+)\)', value):
        parts.append(esc(value[pos:m.start()]))
        parts.append('<link href="' + html.escape(m.group(2), quote=True) + '" color="#007C83">' + esc(m.group(1)) + '</link>')
        pos = m.end()
    parts.append(esc(value[pos:]))
    return ''.join(parts).replace(chr(96), '')
def para(text, style='BodyZA', formatted=False):
    story.append(Paragraph(text if formatted else inline(text), styles[style]))
def heading(text, level=0, toc=True, newpage=False):
    if newpage:
        story.append(PageBreak())
    key = 'h' + str(len(headings) + 1)
    p = Paragraph(esc(text), styles['ChapterZA' if level == 0 else 'SectionZA' if toc else 'FileZA'])
    p.za_key, p.za_title, p.za_level, p.za_toc = key, clean(text), level, toc
    headings.append((key, clean(text), level))
    story.append(p)
def label(key):
    return re.sub(r'(?<=[a-z0-9])(?=[A-Z])', ' ', key).replace('_', ' ').capitalize()
def scalar(value):
    if isinstance(value, bool):
        return 'Yes' if value else 'No'
    if value is None:
        return 'Not specified / not established'
    return str(value)
def fields(value, small=True):
    for k, v in value.items():
        if isinstance(v, dict):
            para('<b>' + esc(label(k)) + '</b>', 'SmallZA', True)
            fields(v, small)
        elif isinstance(v, list):
            if not v:
                text = 'None recorded'
            elif all(not isinstance(x, (list, dict)) for x in v):
                text = '; '.join(scalar(x) for x in v)
            else:
                para('<b>' + esc(label(k)) + '</b>', 'SmallZA', True)
                for x in v:
                    if isinstance(x, dict):
                        fields(x, small)
                    else:
                        para(scalar(x), 'SmallZA')
                continue
            para('<b>' + esc(label(k)) + ':</b> ' + inline(text), 'SmallZA' if small else 'BodyZA', True)
        else:
            para('<b>' + esc(label(k)) + ':</b> ' + inline(scalar(v)), 'SmallZA' if small else 'BodyZA', True)
def markdown(path):
    lines = path.read_text(encoding='utf-8-sig').splitlines()
    buffer = []
    def flush():
        if buffer:
            para(' '.join(buffer))
            buffer.clear()
    for line in lines:
        if line.startswith('# '):
            flush()
            heading(line[2:], 0, True, True)
        elif line.startswith('## '):
            flush()
            heading(line[3:], 1, False)
        elif not line.strip():
            flush()
        elif line.startswith('- '):
            flush()
            para('- ' + line[2:])
        else:
            buffer.append(line)
    flush()
def read(name):
    return json.loads((SOURCE / name).read_text(encoding='utf-8-sig'))
state = read('mission-state.json')
git_head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
story += [Spacer(1, 39)]
para('ZENTRIC ANALYTICS', 'SectionZA')
para('Level 2 engineering<br/>complete reports<br/>and remaining gates', 'CoverZA', True)
para('December 1, 2026 | Owner review edition' if FINAL else 'December 1, 2026 | Review draft')
story.append(Spacer(1, 17))
for key in ['2A', '2B', '2C']:
    para('<b>Level ' + key + ':</b> ' + inline(state.get('levels', {}).get(key, 'Pending')), 'BodyZA', True)
story.append(Spacer(1, 16))
para('Start with A for the outcome and I for decisions. C contains every one of the 22 requirements. Detailed module, finding and per-file records follow the reports. Bookmarks and the contents are clickable.')
para('No production release, real email, live erasure, shared migration or financial transaction is represented as authorized or completed.')
para('Report source snapshot: ' + git_head, 'SmallZA')
para('Runtime source: 9a23e95430bc543ffcbf488a65aa0a9e6d2f8ab9', 'SmallZA')
story.append(PageBreak())
heading('Contents')
toc = TableOfContents()
toc.levelStyles = [styles['TOC0ZA'], styles['TOC1ZA']]
story.append(toc)

reports = [
    'A-EXECUTIVE-OWNER-REPORT.md', 'B-COMPLETE-ENGINEERING-REPORT.md',
    'C-TWENTY-TWO-REQUIREMENTS.md', 'D-SECURITY-DATABASE-ACCEPTANCE.md',
    'E-HRMS-FUNCTIONAL-ACCEPTANCE.md', 'F-PAYROLL-PRIVACY-ACCEPTANCE.md',
    'G-GITHUB-DELIVERY.md', 'H-CONTROLLED-RELEASE-PLAN.md', 'I-OWNER-DECISIONS-AND-GATES.md',
]
for name in reports:
    markdown(SOURCE / name)
    if name.startswith('B-'):
        heading('Eleven finding records', 1, True)
        for finding in read('findings.json'):
            heading(finding['id'] + ' - ' + finding.get('severity', 'assessed').capitalize(), 1, False)
            fields(finding)
    if name.startswith('C-'):
        for item in read('requirements.json'):
            heading(item['id'] + ' - ' + item['originalRequirement'], 1, True, True)
            fields(item)
    if name.startswith('E-'):
        for module in read('hrms-acceptance-matrix.json'):
            heading(module['module'] + ' - acceptance evidence', 1, True, True)
            fields(module)
    if name.startswith('F-'):
        heading('Approved Nigeria configuration preparation', 1, True)
        fields(read('configuration-plans/nigeria-payroll-2026-2035.json'))
        heading('Statutory basis and research limitations', 1, True)
        fields(read('statutory-basis.json'))
    if name.startswith('I-'):
        heading('Owner decision register', 1, True)
        for decision in read('owner-decisions.json'):
            fields(decision)
review = SOURCE / 'J-FINAL-INDEPENDENT-VERIFICATION.md'
if review.exists():
    markdown(review)
else:
    heading('J. Final independent verification - pending', 0, True, True)
    para('This draft does not yet include the separate final reviewer result. Do not infer final technical acceptance.')

heading('K. Complete per-file engineering register', 0, True, True)
records = read('file-changes.json')
para(f'All {len(records)} changed repository paths are listed below with the required 20 fields. Runtime/test records are followed by mission reports and evidence records. Evidence files do not alter application behavior. Historical failure records remain included.')
for i, record in enumerate(sorted(records, key=lambda x: (x['filePath'].startswith('docs/'), x['filePath'])), 1):
    heading(f'{i:03d} - ' + record['filePath'], 1, False)
    fields(record)
heading('L. Executed checks and evidence inventory', 0, True, True)
tests = read('test-evidence.json')
fields({'finalChecks': tests['finalChecks'], 'limits': tests['limits']})
for command in tests['commands']:
    heading(command['label'], 1, False)
    fields(command)
heading('M. Source preservation and embedded evidence', 0, True, True)
para('The complete source-controlled mission records are embedded in this PDF as attachments. They include raw completed check/reproduction logs, command metadata, machine-readable registers and source fingerprints. A PDF reader with an attachments panel can extract them without locating multiple folders. The prior complete report is embedded separately for historical reference; its conclusions are not treated as current acceptance.')
sources = sorted(p for p in SOURCE.rglob('*') if p.is_file())
for p in sources:
    para(p.relative_to(SOURCE).as_posix(), 'SmallZA')
prior = Path('C:/Users/worki/Downloads/Zentric-Analytics-Complete-Report.pdf')
if prior.exists():
    para('Historical attachment: prior-complete-report.pdf (unchanged original December 1 report)', 'SmallZA')
para('Original mission records and historical SQL were not rewritten. New artifacts are dated and scoped. Local fixture credentials, raw database dumps/data directories, real dotenv files and provider secrets are excluded from this report package.')

class ZAReport(BaseDocTemplate):
    def afterFlowable(self, flowable):
        if hasattr(flowable, 'za_key'):
            self.canv.bookmarkPage(flowable.za_key)
            self.canv.addOutlineEntry(flowable.za_title, flowable.za_key, level=flowable.za_level, closed=flowable.za_level > 0)
            if flowable.za_toc:
                self.notify('TOCEntry', (flowable.za_level, flowable.za_title, self.page, flowable.za_key))
def page(canvas, doc):
    canvas.saveState()
    canvas.setStrokeColor(TEAL)
    canvas.setLineWidth(0.6)
    canvas.line(LEFT, H - 36, W - RIGHT, H - 36)
    canvas.setFont('Arial-Bold', 7.5)
    canvas.setFillColor(GREY)
    canvas.drawString(LEFT, H - 27, 'ZENTRIC ANALYTICS | LEVEL 2 ACCEPTANCE')
    canvas.setFont('Arial', 7)
    canvas.drawString(LEFT, 28, 'Controlled engineering evidence | Live release requires explicit owner authorization')
    canvas.drawRightString(W - RIGHT, 28, str(doc.page))
    canvas.restoreState()
temp_pdf = TMP / 'rendered-body.pdf'
doc = ZAReport(str(temp_pdf), pagesize=(W, H), leftMargin=LEFT, rightMargin=RIGHT, topMargin=TOP, bottomMargin=BOTTOM, title='Zentric Analytics - Level 2 Complete Reports and Remaining Gates', author='Zentric Analytics Engineering')
doc.addPageTemplates(PageTemplate(id='ZA', frames=Frame(LEFT, BOTTOM, WIDTH, H - TOP - BOTTOM, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0), onPage=page))
doc.multiBuild(story)
reader = PdfReader(temp_pdf)
writer = PdfWriter()
writer.clone_document_from_reader(reader)
inputs = []
for p in sources:
    name, data = p.relative_to(SOURCE).as_posix(), p.read_bytes()
    writer.add_attachment(name, data)
    inputs.append({'name': name, 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)})
if prior.exists():
    data = prior.read_bytes()
    writer.add_attachment('prior-complete-report.pdf', data)
    inputs.append({'name': 'prior-complete-report.pdf', 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)})
with OUT.open('wb') as stream:
    writer.write(stream)
audit = {'pdf': str(OUT), 'sourceSnapshot': git_head, 'pages': len(reader.pages), 'records': len(records), 'requirements': len(read('requirements.json')), 'modules': len(read('hrms-acceptance-matrix.json')), 'sourceFiles': inputs, 'bytes': OUT.stat().st_size, 'sha256': hashlib.sha256(OUT.read_bytes()).hexdigest(), 'final': FINAL}
(TMP / ('final-assembly.json' if FINAL else 'draft-assembly.json')).write_text(json.dumps(audit, indent=2), encoding='utf-8')
print(json.dumps({k:v for k,v in audit.items() if k != 'sourceFiles'}, indent=2))
