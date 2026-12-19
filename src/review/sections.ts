// Slices are review checkpoints, not new physical pages.
export const reviewSectionSize=4000;
export const analysisWindow=8;
export const legacyAnalysisWindow=32;

export function reviewSections(text:string) {
  const sections:{start:number;end:number;text:string}[]=[];
  let start=0;
  while(start<text.length){
    let end=Math.min(start+reviewSectionSize,text.length);
    if(end<text.length){
      for(const separator of ['\n\n','\n',' ']){
        const boundary=text.lastIndexOf(separator,end-separator.length);
        if(boundary>=start+reviewSectionSize/2){end=boundary+separator.length;break;}
      }
      if(/[\uD800-\uDBFF]/.test(text[end-1]))end--;
    }
    sections.push({start,end,text:text.slice(start,end)});
    start=end;
  }
  return sections;
}

export function coversExactly(expected:string[],actual:string[]) {
  const found=new Set(actual);
  return found.size===actual.length&&actual.length===expected.length&&expected.every(id=>found.has(id));
}
