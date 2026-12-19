import {pathToFileURL} from 'node:url';

export async function checkBoardWorker(load=fetch) {
  for (const route of ['examples','walk']) {
    const url='https://pages.teyalaw.com/'+route+'/'+'0'.repeat(43)+'/narration';
    const response=await load(url,{method:'HEAD',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
    if (response.status!==405 || response.headers.get('X-Teya-Board')!=='cues-0-5')
      throw Error('Deploy and verify the board-compatible teya-pages Worker first: '+route);
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await checkBoardWorker();
