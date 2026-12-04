import "server-only"
import PptxGenJS from "pptxgenjs"
import JSZip from "jszip"
import { structure } from "./providers"
import type { Slide } from "./types"

export async function buildPresentation(title:string, content:Slide[]) {
  const {slides}=structure.parse({slides:content}), p=new PptxGenJS()
  p.layout="LAYOUT_WIDE";p.title=title;p.author="势途 GEO";p.subject=title
  p.theme={headFontFace:"Microsoft YaHei",bodyFontFace:"Microsoft YaHei"}
  for (const [i,s] of slides.entries()) {
    const page=p.addSlide(); page.background={color:"F5F6F2"}
    page.addText(title,{x:.65,y:.35,w:11.6,h:.45,fontSize:12,color:"42736E",margin:0,fit:"shrink"})
    page.addText(s.title,{x:.65,y:1.1,w:11.9,h:1.2,fontSize:s.title.length>24?29:35,bold:true,color:"143B3A",margin:0,breakLine:false,valign:"middle"})
    s.bullets.forEach((b,j)=>{
      const y=2.65+j*.98
      page.addText(String(j+1).padStart(2,"0"),{x:.68,y,w:.55,h:.7,fontSize:14,color:"588078",margin:0,valign:"middle"})
      page.addText(b,{x:1.4,y,w:11.15,h:.82,fontSize:b.length>44?17:21,color:"233A3A",margin:0,valign:"middle"})
    })
    page.addText(`${i+1} / ${slides.length}`,{x:11.5,y:7.0,w:1.2,h:.24,align:"right",margin:0,fontSize:10,color:"536563"})
  }
  const b=Buffer.from(await p.write({outputType:"nodebuffer",compression:true}) as Uint8Array)
  const zip=await JSZip.loadAsync(b,{checkCRC32:true})
  if (!zip.file("ppt/presentation.xml") || slides.some((_,i)=>!zip.file("ppt/slides/slide"+(i+1)+".xml"))) throw Error("PPTX validation failed")
  return b
}
