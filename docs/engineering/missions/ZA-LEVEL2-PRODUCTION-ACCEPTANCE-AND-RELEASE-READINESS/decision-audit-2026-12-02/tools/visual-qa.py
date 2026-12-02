from pathlib import Path
import subprocess,json
from PIL import Image,ImageOps,ImageDraw
ROOT=Path.cwd();TMP=ROOT/'tmp/pdfs/master-decision-audit';PDF=ROOT/'output/pdf/Zentric-Analytics-Master-Decision-and-Blocker-Audit.pdf'
BIN=Path('C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/native/poppler/Library/bin/pdftoppm.exe')
subprocess.run([str(BIN),'-r','32','-png',str(PDF),str(TMP/'thumb')],check=True,capture_output=True)
files=sorted(TMP.glob('thumb-*.png'))
for start in range(0,len(files),36):
    sheet=Image.new('RGB',(6*280,6*415),'#d9e2e7');draw=ImageDraw.Draw(sheet)
    for i,f in enumerate(files[start:start+36]):
        im=Image.open(f).convert('RGB');im.thumbnail((266,384));x=(i%6)*280+7;y=(i//6)*415+20;sheet.paste(im,(x,y));draw.text((x,y-16),'Page '+str(start+i+1),fill='black')
    sheet.save(TMP/f'contact-{start//36+1}.jpg')
for page in [1,2,12,20,26,53,87,112,115,121]:
    subprocess.run([str(BIN),'-f',str(page),'-l',str(page),'-r','95','-singlefile','-png',str(PDF),str(TMP/f'page-{page}')],check=True,capture_output=True)
print('Rendered',len(files),'thumbnails, 4 contact sheets and 10 detailed sample pages.')
