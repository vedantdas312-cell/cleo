// Rebuild the static iMessage previews with CHROME_BIN pointing to a headless Chromium binary.
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const photo = readFileSync('src/review/jesse-strauss.jpg').toString('base64');
const inventory = {
  lawyer: ['Legal counsel', 'Jesse Strauss', 'Your Fractional General Counsel',
    '<img src="data:image/jpeg;base64,'+photo+'" alt="">'],
  payment: ['Payment terms', 'Shall or may?', 'See how one word changes the deal.',
    '<div class="word first">shall</div><div class="word last">may</div>'],
  upload: ['Google Drive', 'What to upload', 'A checklist for each folder.',
    '<div class="folder"></div><div class="paper"></div><div class="front"></div>'],
  review: ['Private', 'Your review', 'Open in your browser.',
    '<div class="loop"></div><div class="lock"></div>']
};
const style = `
*{box-sizing:border-box}
body{margin:0;color:white;background:#0a0a0a;font-family:"Atlas Sans",system-ui,sans-serif;padding:0 66px}
header{height:150px;display:flex;align-items:center;font-size:66px;font-weight:550;letter-spacing:-.03em;border-bottom:2px solid #ffffff24}
header:before{content:"";height:45px;width:45px;margin:12px 18px 0 5px;background:radial-gradient(#468cff 3.8px,transparent 4px) 0 0/11px 11px;transform:skewY(-12deg)}
main{display:flex;align-items:center;justify-content:space-between;height:470px}
small{font:500 27px ui-monospace,monospace;text-transform:uppercase;letter-spacing:.08em;color:#83b5ff}
h1{font-size:91px;letter-spacing:-.012em;font-weight:510;line-height:1.04;margin:22px 0 24px}
p{font-size:37px;letter-spacing:-.005em;color:#dededa;margin:0}
figure{margin:0;position:relative;width:338px;height:338px}
img{width:100%;height:100%;object-fit:cover;border-radius:52px}
.word{position:absolute;font-size:72px;letter-spacing:-.04em;font-weight:550;color:#081025;width:270px;text-align:center;padding:27px 0;border-radius:33px}
.first{top:26px;left:0;background:#83b5ff;transform:rotate(-9deg)}
.last{bottom:25px;right:4px;background:#ffc56a;transform:rotate(8deg)}
.folder,.paper,.front,.loop,.lock{position:absolute;border-radius:30px}
.folder{inset:64px 10px 49px;background:#468cff;transform:rotate(-6deg)}
.paper{inset:40px 42px 62px;background:#ffe19d;transform:rotate(8deg)}
.front{inset:117px 9px 48px;background:#9fc7ff;transform:rotate(-6deg)}
.loop{inset:24px 80px 110px;border:32px solid #d5c9ff;border-radius:150px}
.lock{inset:141px 39px 27px;background:#468cff}
.lock:after{content:"";position:absolute;inset:52px 115px;background:#09152c;border-radius:50px}`;
const temp = mkdtempSync(join(tmpdir(),'teya-cards-'));
try {
  for (const [key,[label,title,detail,art]] of Object.entries(inventory)) {
    const file = join(temp,key+'.html');
    writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${style}</style><header>teya</header>
      <main><section><small>${label}</small><h1>${title}</h1><p>${detail}</p></section><figure>${art}</figure></main>`);
    execFileSync(process.env.CHROME_BIN || 'chromium', [
      '--headless','--disable-gpu','--hide-scrollbars','--no-first-run','--user-data-dir='+temp,
      '--window-size=1200,630','--force-device-scale-factor=1','--screenshot=pages/previews/'+key+'.png',pathToFileURL(file).href
    ], {timeout:15000});
  }
} finally { rmSync(temp,{recursive:true,force:true}); }
