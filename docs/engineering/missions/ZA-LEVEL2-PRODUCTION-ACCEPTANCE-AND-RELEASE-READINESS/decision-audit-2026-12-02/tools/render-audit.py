from pathlib import Path
import json, re, hashlib, shutil, zipfile
from xml.sax.saxutils import escape
from reportlab.pdfgen import canvas
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak, KeepTogether, Table, TableStyle
from reportlab.platypus.tableofcontents import TableOfContents
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.enums import TA_LEFT
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from pypdf import PdfReader, PdfWriter

ROOT=Path.cwd(); REPO=ROOT/'Zentricanalytics.com'
AUDIT=REPO/'docs/engineering/missions/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/decision-audit-2026-12-02'
OUT=ROOT/'output/pdf'; TMP=ROOT/'tmp/pdfs/master-decision-audit'; OUT.mkdir(parents=True,exist_ok=True); TMP.mkdir(parents=True,exist_ok=True)
DEST=Path('C:/Users/worki/Downloads'); NAME='Zentric-Analytics-Master-Decision-and-Blocker-Audit.pdf'
def read(n):return json.loads((AUDIT/n).read_text(encoding='utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
pdfmetrics.registerFont(TTFont('ZBody','C:/Windows/Fonts/calibri.ttf'))
pdfmetrics.registerFont(TTFont('ZBold','C:/Windows/Fonts/calibrib.ttf'))
pdfmetrics.registerFontFamily('ZBody',normal='ZBody',bold='ZBold',italic='ZBody',boldItalic='ZBold')
NAVY=colors.HexColor('#102d43'); TEAL=colors.HexColor('#007d87'); GRAY=colors.HexColor('#4d5c66'); LIGHT=colors.HexColor('#edf5f7')
styles=getSampleStyleSheet()
for k in ['Normal','BodyText']:styles[k].fontName='ZBody'
styles.add(ParagraphStyle(name='Body',fontName='ZBody',fontSize=10,leading=13.8,spaceAfter=7,textColor=NAVY,splitLongWords=1))
styles.add(ParagraphStyle(name='Small',fontName='ZBody',fontSize=8.4,leading=10.8,spaceAfter=5,textColor=NAVY,splitLongWords=1))
styles.add(ParagraphStyle(name='Tiny',fontName='ZBody',fontSize=7.5,leading=9.4,spaceAfter=4,textColor=GRAY,splitLongWords=1))
styles.add(ParagraphStyle(name='Executive',fontName='ZBody',fontSize=9.5,leading=12.3,spaceAfter=5,textColor=NAVY,splitLongWords=1))
styles.add(ParagraphStyle(name='TitleZ',fontName='ZBold',fontSize=30,leading=34,spaceAfter=18,textColor=NAVY))
styles.add(ParagraphStyle(name='H1Z',fontName='ZBold',fontSize=21,leading=25,spaceAfter=14,textColor=NAVY,keepWithNext=True))
styles.add(ParagraphStyle(name='H2Z',fontName='ZBold',fontSize=13,leading=17,spaceBefore=10,spaceAfter=7,textColor=TEAL,keepWithNext=True))
styles.add(ParagraphStyle(name='H3Z',fontName='ZBold',fontSize=10,leading=13,spaceBefore=6,spaceAfter=4,textColor=TEAL,keepWithNext=True))

def clean(x):
    # Light typographic cleanup of compact historical prose; identifiers/paths remain unchanged in embedded JSON.
    s=str(x).replace('\u2014',' - ').replace('\u2013','-').replace('\u2011','-').replace('\u2019',"'").replace('\u2265','>=').replace('\u2264','<=')
    replacements={'all21':'all 21','all8':'all 8','within48hours':'within 48 hours','exceed48hours':'exceed 48 hours','beyond2':'beyond 2','firstNGN':'first NGN','atleast':'at least','Atleast':'At least','February28':'February 28','2026-2035':'2026-2035','sixmonths':'six months','halfup':'half up','2decimals':'2 decimals','30day':'30-day','1hour':'1 hour','4hours':'4 hours','8existing':'8 existing','8pending':'8 pending','exactcandidate':'exact candidate','allmandatory':'all mandatory','no21separate':'no 21 separate','isnot':'is not','companyfacts':'company facts','NOT_CERTIFIED':'NOT_CERTIFIED'}
    for a,b in replacements.items():s=s.replace(a,b)
    return s
def fmt(v):
    if v is None:return 'None recorded'
    if isinstance(v,bool):return 'Yes' if v else 'No'
    if isinstance(v,list):return '; '.join(fmt(x) for x in v) or 'None'
    if isinstance(v,dict):return '; '.join(re.sub(r'(?<=[a-z])(?=[A-Z])',' ',str(k)).capitalize()+': '+fmt(x) for k,x in v.items())
    return clean(v)
story=[]
def p(s,style='Body'):story.append(Paragraph(escape(clean(s)).replace('\n','<br/>'),styles[style]))
def field(label,value,small=False):
    sty='Small' if small else 'Body';story.append(Paragraph('<b>'+escape(label)+':</b> '+escape(fmt(value)).replace('\n','<br/>'),styles[sty]))
def h2(s):p(s,'H2Z')
def section(s):
    story.append(PageBreak());p(s,'H1Z')
def bullet(s,small=False):p('- '+fmt(s),'Small' if small else 'Body')
def notes():
    p('Your response: accept the stated recommendation with required facts, select another listed option, or defer. Record conditions and secure evidence references. Operational approvals also need the completed exact packet, operator, window and caps.','Tiny')
    story.append(Spacer(1,8))

class Doc(SimpleDocTemplate):
    def afterFlowable(self,f):
        if isinstance(f,Paragraph) and f.style.name=='H1Z':
            txt=f.getPlainText();key='s'+hashlib.sha256(txt.encode()).hexdigest()[:12]
            self.canv.bookmarkPage(key);self.canv.addOutlineEntry(txt,key,0,False);self.notify('TOCEntry',(0,txt,self.page,key))
def footer(c,d):
    c.saveState();w,h=d.pagesize;c.setStrokeColor(TEAL);c.setLineWidth(.65);c.line(42,h-35,w-42,h-35)
    c.setFont('ZBody',8);c.setFillColor(GRAY);c.drawString(42,h-28,'ZENTRIC ANALYTICS  /  OWNER DECISION AUDIT')
    c.drawString(42,25,'December 2, 2026  |  Audit only - operations not authorized');c.drawRightString(w-42,25,str(d.page));c.restoreState()

base=read('audit-baseline.json');b=read('master-blocker-register.json');q=read('owner-questionnaire.json');validation=read('audit-validation.json');plan=read('execution-plan-48h.json');decisions=read('existing-owner-decisions.json');ops=read('operational-authorizations.json')
story.append(Spacer(1,56));p('ZENTRIC ANALYTICS','H2Z');p('Master owner-decision & production-readiness blocker audit','TitleZ');p('One coordinated review across the entire original mission','H2Z');p('Prepared December 2, 2026 | America/Los_Angeles')
story.append(Spacer(1,15))
for t in ['8 workstreams  /  59 original acceptance criteria','22 requirements  /  21 HRMS modules  /  24 payroll topics','50 findings  /  18 question groups  /  20 controlled operations']:p(t,'H2Z')
story.append(Spacer(1,18));p('Decision package, not a production-readiness declaration. The owner can answer the consolidated questionnaire once. Exact staging/provider/release operations remain separately controlled. The proposed 48-hour plan is conditional, not guaranteed.')
p('Start with A and C. Existing approvals are in D. The full 22-field register, source references and legal pinpoints follow in the same PDF. Machine-readable JSON records are embedded and also supplied as a companion ZIP.','Small')
field('Verified source baseline',base['baseline'],True);field('Reviewed executable runtime',base['runtime'],True);field('Main / deployed production baseline',base['remoteMain'],True)
section('Contents and reading guide');toc=TableOfContents();toc.levelStyles=[ParagraphStyle(name='TOCZ',fontName='ZBody',fontSize=10,leading=14,leftIndent=0,firstLineIndent=0,spaceBefore=6,textColor=NAVY)];story.append(toc)
p('Owner route: A -> C -> D -> G. Operational review: F. Detailed verification: H, payroll, E, B and source appendices. Use PDF bookmarks to jump between sections.','Small')
section('A. Executive blocker summary'); executive_start=len(story)
p('The repository contains substantial completed engineering, but whole-mission production acceptance is incomplete. The reviewed runtime remains e5b3bb3, with feature and dev at b23026b before this documentation-only audit. Main remains b984207. No application behavior was changed for this assignment.')
for label,value in [('Highest-impact business inputs','Q01-Q06: actual employer/registration evidence, workforce and periods, applicable scheme facts, existing pay conventions, actual user responsibilities and HR handbook. Hosted production has no pay groups or jurisdiction versions; its entity fields are unpopulated.'),('Privacy and legal evidence','Q07-Q09: company-wide processing facts, purposes/agreements and retention/key custody. Specific primary provisions require targeted privacy vetting in applicable cases; unsupported blanket external payroll-policy approval remains removed.'),('Recovery and operational readiness','Q10/Q13-Q17: fresh provider recovery proof, restricted DB runtime, separate migrator, writer fencing, exact migrations and selected provider/job acceptance. Existing recovery declarations are stale and both runtime roles have excessive creation privileges.'),('Public website','Q11 resolves a genuine apex/www conflict. Staging currently allows crawling without a noindex response. Correct route-specific candidate canonicals already exist; old live placeholder content is a release gap, not another mailbox decision.'),('Final release','Q18 reserves one exact final go/no-go. Main publication can trigger the archive cron. Passing tests and policy answers do not approve unknown future production code.')]:field(label,value)
h2('What is preserved rather than reopened')
for t in ['Nigeria-only internal launch; Lagos contact/calendar timing; February 28 and 2026-2035 payroll policy; approved contact and HR email identities.','Closed historical 2026.2/.3 checksum discrepancy through formal owner correction; original bytes were not recovered. Candidate .10 engineering decisions remain accepted but NOT_CERTIFIED.','Prior 3,371 offline tests, 95 PostgreSQL tests, types/lint/build and independent review are preserved as bounded evidence. They were not rerun against unchanged runtime in this audit.','Current outboxes show only DELIVERED groups: 24 production and 102 staging rows. That does not prove inbox receipt and does not establish a held-message replay backlog.']:bullet(t)
h2('Decision types and limits');field('Finding classification counts',validation['classificationCounts']);p('The 50 records include confirmed blockers, risks and unverified acceptance requirements; they are not 50 requests for owner policy. There are 12 business/factual question groups and six consolidated operation groups. Codex supplies SQL, ARNs, hashes and technical design; the owner supplies company facts, policy choices and exact operational scope.')
h2('48-hour feasibility');p(plan['feasibility']);p(plan['estimatedEffort']);p(plan['maximumSafeAchievable']);p('Read C and answer Q01-Q18 with existing evidence references wherever possible. This assignment stops after delivery; no automatic engineering or operational phase begins.')

for flow in story[executive_start:]:
    if isinstance(flow,Paragraph) and flow.style.name=='Body':flow.style=styles['Executive']
section('C. Consolidated owner questionnaire')
p('Answer the following 18 groups in one coordinated review. Existing policy references may answer several fields. Do not paste secrets, employee pay, tax identifiers, bank details or applicant documents. Codex prepares low-level resource manifests. A recommended default is a proposal until accepted.')
p('Priority: first Q01-Q06 and Q02 authority mapping, then Q07-Q10 privacy/recovery facts, Q11-Q12 host/inboxes, and Q13-Q18 separately scoped operations. Missing final candidate evidence can be reserved for the one final checkpoint instead of granting blanket authority.')
for x in q:
    story.append(PageBreak());h2(x['id']+' - '+x['title']);field('Type',x['kind']);p(x['question']);field('What Codex found',x['whatCodexFound']);field('Why it matters',x['whyItMatters']);field('Recommendation',x['recommendation']);h2('Available choices')
    for y in x['choices']:bullet(y)
    field('What you must supply',x['ownerMustSupply']);field('After your answer',x['afterAnswer'])
    if x.get('authorizationScope'):field('Operation boundary',x['authorizationScope'])
    notes()

section('D. Existing approved decisions')
p('These decisions remain established. Do not repeat them unless a specific new conflict is identified. Historical raw decision records are preserved in the embedded machine-readable register; old unanswered ODR-010 to ODR-013 requests are consolidated into Q01-Q18 rather than called approvals.')
for x in decisions['decisions']:h2(x['id']+' - '+x['subject']);p(x['decision']);field('Evidence',x['evidence'],True)

section('G. Proposed 48-hour completion plan')
p(plan['feasibility']);field('Clock starts',plan['clockStarts']);field('Effort estimate',plan['estimatedEffort']);p(plan['resourceAssumption']);h2('Critical path')
for i,x in enumerate(plan['criticalPath']):bullet(str(i+1)+'. '+x)
for x in plan['windows']:h2('T+'+x['hours']+' hours - '+x['lanes']);p(x['work']);field('Exit criterion',x['exit'])
h2('Conditions that may defeat the target')
for x in plan['externalConditions']:bullet(x)
h2('Maximum safe scope if blocked');p(plan['maximumSafeAchievable']);field('Mandatory stopping point',plan['mandatoryStop']);p('This is a proposed execution plan, not an unattended run, staffing assignment or automatic schedule. Concurrency requires actual available authorized operators and independent verification capacity. No requirement is removed to make the target look achievable.')

section('H. Original mission completion gap analysis')
p('The full original scope is retained. Source/test evidence does not automatically close real-service, provider or business acceptance. The following crosswalks preserve all eight workstreams, all original required-acceptance bullets, the 22 accountability requirements and all 21 module records.')
ws=read('workstream-gap-analysis.json')
for x in ws:h2('W'+str(x['id'])+' - '+x['name']);field('Implemented',x['implemented']);field('Verified',x['verified']);field('Remaining',x['remaining']);field('Blockers',x['blocks'],True)
h2('Scope preserved and optional functionality excluded')
p('Performance and compensation interactions in the original HR scope remain covered through existing workflows and payroll input integration even though the established 21-screen matrix names a different set of administrative modules. Verify applicable existing behavior; do not introduce deferred advanced compensation, automatic promotion or AI employment decisions. Additional countries, external commercial tenants and Unit 10 are not invented as launch requirements. Real banking, filing or live erasure are not proxies for software readiness.')
section('H1. All 59 original acceptance criteria')
for x in read('original-acceptance-crosswalk.json'):h2(x['id']);p(x['originalAcceptanceCriterion']);field('Evidence',x['implementedAndVerifiedEvidence'],True);field('Current gap references',x['currentGaps'],True)
p('Original wording is preserved from E46. The referenced B records distinguish implemented controlled evidence from the actual remaining acceptance; listing a criterion here does not reopen it as a demonstrated defect. Professional-review wording is governed by ODR-007 and the specifically identified statutory exceptions.')
section('H2. The 22 accountability requirements')
for x in read('requirements-gap-matrix.json'):
    h2(x['id']+' - '+x['requirement']);field('Implementation paths',x['implementedEvidence'],True);field('Prior controlled checks',x['priorControlledChecks'],True);field('Remaining blockers',x['remainingBlockers']);p(x['status'],'Small')
    if x.get('supersededClaims'):field('Superseded claim',x['supersededClaims'],True)
section('H3. The 21 HRMS module records')
for x in read('hrms-21-module-gap-matrix.json'):h2(x['module']);field('Source',x['source'],True);field('Controlled workflow',x['controlledWorkflow'],True);field('Prior roles/tenant/recovery/browser evidence',x['priorEvidence'],True);field('Remaining acceptance',x['remaining']);field('Dependencies',x['relatedBlockers'],True)

section('Payroll. Detailed decision and evidence audit')
p('These 24 topics separate already accepted policy, business facts, Codex statutory research and real certification dependencies. The owner is not asked to invent tax formulas. .9/.10 candidate files and hold fixtures do not establish supported authoritative runtime payroll. The closed historical checksum correction remains closed.')
for x in read('payroll-decision-audit.json'):h2(x['id']+' - '+x['topic']);field('Verified state',x['verifiedState']);field('Owner decision/facts',x['ownerDecisionOrFacts']);field('Owner supplies',x['ownerSupplies']);field('Codex research and acceptance',x['codexResearchAndAcceptance']);field('References',x['blockers']+[x['sources']],True)

section('F. Operational authorization register')
p(ops['default']);p('These 20 operations consolidate into Q13-Q18 where applicable, with conditional legal procurement in Q07 and explicitly excluded live erasure/financial actions. Every target/action remains separately controlled. Unknown technical details are Codex preparation dependencies, not a request for the owner to design infrastructure.')
for x in ops['operations']:h2(x['id']+' - '+x['operation']);field('Question',x['question']);field('Target',x['target']);field('Actions',x['actions']);field('Prerequisites and exact packet',x['preconditionsAndExactPacket']);field('Rollback and irreversible effects',x['rollbackAndIrreversibility']);field('Status',x['status']);field('Blockers',x['blockers'],True)

section('E. Engineering-only work register')
p('These 21 items are Codex responsibilities. They do not ask the owner to choose software architecture or invent statutory formulas. The present audit does not execute them; use the definitive post-answer scope and separate operational permissions for shared effects.')
for x in b:
    if x['classification']=='engineering responsibility':h2(x['blockerId']+' - '+x['affectedSubsystem']);p(x['recommendedAnswerOrApproach']);field('Acceptance',x['objectiveCompletionAndAcceptanceCriteria']);field('Prerequisites',x['dependentDecisionsOrTasks'],True);field('Estimate',x['estimatedComplexityAndCriticalPath'],True)

section('B. Full master blocker register - 22 fields each')
p('The complete 50 records follow. Severity is risk/readiness priority, not proof of a new software defect. Exact questions are consolidated in C. E references resolve to paths and SHA-256 in the evidence appendix; L references resolve to primary legal/technical sources. Dependencies form a validated acyclic prerequisite graph.')
labels=['1. Blocker ID','2. Original workstream and requirement','3. Subsystem','4. Verified current state','5. Evidence references','6. Unresolved issue','7. Finding type','8. Classification','9. Existing owner decision','10. Exact question','11. Recommended answer/approach','12. Alternatives and consequences','13. Legal/technical evidence','14. Affected operational areas','15. Severity and priority','16. Prerequisite decisions/tasks','17. Engineering unlocked','18. Existing implementation authority','19. Separate operational approval','20. Objective acceptance','21. Complexity / critical path estimate','22. Status / accountable decision-maker']
for x in b:
    story.append(PageBreak());h2(x['blockerId']+' - '+x['affectedSubsystem'])
    for label,(key,value) in zip(labels,x.items()):field(label,value,True)

section('Sources. Primary legal and technical authorities')
legal=read('legal-research.json');p(legal['limits'])
for x in legal['sources']:
    h2(x['id']+' - '+x['authority']);field('Pinpoint',x['pinpoint']);p(x['finding']);field('Status and limitation',x['status']);story.append(Paragraph('<link href="'+escape(x['url'],{'"':'&quot;'})+'" color="#007d87">'+escape(x['url'])+'</link>',styles['Small']))
h2('Retrieval and evidence limitations')
for x in legal.get('retrievalLimitations',[]):bullet(x)
section('Evidence. Source paths, hashes and audit integrity')
p('The report is anchored to the verified baseline, not an assumption that all live resources run it. Local paths are repository-relative unless explicitly marked otherwise. SHA-256 hashes were rechecked. E01-E41 are existing source-controlled records; E42-E49 include current read-only observations, owner scope and workflow/source receipts. Raw legal source bytes are not represented as visually verified.')
for x in read('evidence-index.json'):h2(x['id']+' - '+x.get('kind','Evidence'));field('Path',x['path'],True);field('SHA-256',x['sha256'],True)
h2('Document validation');field('Coverage',validation);p('Observed failed query quoting and source retrieval attempts are documented as failures, not successful tests. No new runtime test claim is made. The prior consolidated PDF and historical registers remain unchanged. This new package is self-contained for the decision review; it does not append 1,339 historical pages.','Small')
h2('How to return one answer package');p('Reply in this chat with Q01-Q18 and your selections/facts/references, or edit the companion owner-answer-template.json. Mark deferred operations explicitly. Preserve secure references instead of private identifiers. After answers, Codex can establish the definitive executable scope and return once for any necessarily unknown final release packet. No automatic operations follow from delivery.')

raw=TMP/'audit-rendered.pdf';doc=Doc(str(raw),pagesize=(595.276,841.89),rightMargin=43,leftMargin=43,topMargin=50,bottomMargin=43,title='Zentric Analytics - Master Owner Decision and Production Readiness Audit',author='Zentric Analytics engineering audit')
doc.multiBuild(story,onFirstPage=footer,onLaterPages=footer)
# Embed every audit JSON plus Markdown deliverable; preserve searchable text and bookmarks.
writer=PdfWriter();writer.clone_document_from_reader(PdfReader(raw));attachments=[]
for f in sorted(AUDIT.rglob('*')):
    if f.is_file() and f.suffix.lower() in {'.json','.md'}:
        name=f.relative_to(AUDIT).as_posix();writer.add_attachment(name,f.read_bytes());attachments.append({'name':name,'sha256':sha(f)})
final=OUT/NAME
with final.open('wb') as f:writer.write(f)
reader=PdfReader(final);texts=[page.extract_text() or '' for page in reader.pages];alltext='\n'.join(texts)
for expected in [x['blockerId'] for x in b]+[x['id'] for x in q]+[x['id'] for x in read('requirements-gap-matrix.json')]+[x['module'] for x in read('hrms-21-module-gap-matrix.json')]:
    if expected not in alltext:raise RuntimeError('Missing PDF text '+expected)
assert len(reader.attachments)==len(attachments)
for x in attachments:
    data=reader.attachments[x['name']][0]
    assert hashlib.sha256(data).hexdigest()==x['sha256']
prior=Path(base['latestReport']['path']);assert sha(prior)==base['latestReport']['sha256'],'Prior report changed'
shutil.copy2(final,DEST/NAME)
zipname='Zentric-Analytics-Master-Decision-Audit-Records.zip'
with zipfile.ZipFile(DEST/zipname,'w',zipfile.ZIP_DEFLATED) as z:
    for f in sorted(AUDIT.rglob('*')):
        if f.is_file():z.write(f,f.relative_to(AUDIT))
    z.writestr('delivery-note.txt','Read the single PDF first. Answer Q01-Q18. This audit does not authorize implementation or operations.\n')
shutil.copy2(AUDIT/'owner-answer-template.json',DEST/'Zentric-Analytics-Owner-Answer-Template.json')
page_index={}
for needle in ['A. Executive blocker summary','Q01 -','Q07 -','Q15 -','D. Existing approved','G. Proposed','H1. All','H2. The','H3. The','PAY-01','OP01','OP20','E. Engineering-only','B01 -','B25 -','B50 -','L14 -','E49 -']:
    found=[i+1 for i,t in enumerate(texts) if needle in t];page_index[needle]=found[-1] if found else None
receipt={'date':'2026-12-02','pdf':str(DEST/NAME),'pages':len(reader.pages),'bytes':final.stat().st_size,'sha256':sha(final),'recordsZip':str(DEST/zipname),'zipSha256':sha(DEST/zipname),'embeddedAttachments':attachments,'samplePages':page_index,'priorReportUnchanged':True,'runtimeSource':base['runtime'],'sourceBaseline':base['baseline'],'auditOnly':True,'visualQA':'Pending rendered inspection'}
(TMP/'delivery-receipt.json').write_text(json.dumps(receipt,indent=2),encoding='utf-8');(TMP/'extracted.txt').write_text(alltext,encoding='utf-8');print(json.dumps({k:v for k,v in receipt.items() if k!='embeddedAttachments'},indent=2))
