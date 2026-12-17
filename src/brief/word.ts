import JSZip from 'jszip';
import { inspectDocx } from '../docx.ts';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const preamble = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const label = 'AI-PREPARED PRELIMINARY DRAFT';
const styles = {
  Normal: ['both',160,false],
  Title: ['center',60,true],
  Subtitle: ['center',240,false],
  Article: ['center',160,true],
  Caption: ['center',120,true],
  Heading1: ['left',160,true],
  Citation: ['left',120,false],
} as const;
type Style = keyof typeof styles;
function clean(value:string) {
  return value.toWellFormed().replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffe\uffff]/g,' ').replace(/\r\n?/g, '\n').replace(/\t/g,' ');
}
function run(value:string) {
  const xml = value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('\n','</w:t><w:br/><w:t xml:space="preserve">');
  return `<w:r><w:t xml:space="preserve">${xml}</w:t></w:r>`;
}
const formatting = Object.entries(styles).map(([name,[align,after,bold]]) =>
  `<w:style w:type="paragraph" w:styleId="${name}"${name==='Normal'?' w:default="1"':''}>
    <w:name w:val="${name}"/><w:pPr>${bold?'<w:keepNext/>':''}<w:widowControl/>
    <w:spacing w:after="${after}"/>${name==='Citation'?'<w:ind w:left="360" w:right="360"/>':''}
    <w:jc w:val="${align}"/></w:pPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/>
    ${bold?'<w:b/>':''}<w:sz w:val="${name==='Citation'?21:24}"/></w:rPr></w:style>`).join('');

export class BriefDocument {
  lines:{style:Style;text:string}[]=[];
  stamp:string;
  constructor(title:string,stamp:string){
    this.stamp=stamp;
    this.add(title.toUpperCase(),'Title');
    this.add(label,'Title');
    this.add(stamp+'  •  For review by counsel only','Subtitle');
  }
  add(text:string,style:Style='Normal'){this.lines.push({style,text:clean(text)});}
  article(number:string,caption:string){
    this.add('ARTICLE '+number,'Article');
    this.add(caption.toUpperCase(),'Caption');
  }
  async bytes(){
    const zip=new JSZip();
    const part=(name:string,xml:string)=>zip.file(name,preamble+xml,{createFolders:false,date:new Date('2000-01-01T00:00:00Z')});
    const rel=(entries:string)=>`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries}</Relationships>`;
    part('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      ${['document','styles','footer'].map(name=>`<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name==='document'?'document.main':name}+xml"/>`).join('')}</Types>`);
    part('_rels/.rels',rel(`<Relationship Id="main" Type="${r}/officeDocument" Target="word/document.xml"/>`));
    part('word/_rels/document.xml.rels',rel(['styles','footer'].map(name=>
      `<Relationship Id="${name}" Type="${r}/${name}" Target="${name}.xml"/>`).join('')));
    part('word/styles.xml',`<w:styles xmlns:w="${w}">${formatting}</w:styles>`);
    part('word/footer.xml',`<w:ftr xmlns:w="${w}"><w:p><w:pPr><w:pStyle w:val="Citation"/><w:jc w:val="center"/></w:pPr>
      ${run(label+'  •  '+this.stamp+'  •  ')}<w:fldSimple w:instr="PAGE"/></w:p></w:ftr>`);
    part('word/document.xml',`<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>
      ${this.lines.map(({text,style})=>`<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${run(text)}</w:p>`).join('')}
      <w:sectPr><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>
      </w:body></w:document>`);
    const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
    const {paragraphs}=await inspectDocx(bytes);
    if(paragraphs.length!==this.lines.length||paragraphs.some((p,i)=>p.text!==this.lines[i].text))
      throw new Error('Preliminary draft text did not round-trip.');
    return bytes;
  }
}
