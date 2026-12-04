import { maxFileSize, uploadChunk, type FileKind } from "./types"

export async function uploadOfficeParts(base: string, file: File, id: string, progress?: (message:string)=>void) {
  if (!file.size || file.size > maxFileSize) throw Error("请选择 100 MB 以内的非空文件。")
  for (let offset=0,n=0; offset<file.size; offset+=uploadChunk,n++) {
    progress?.("正在上传 " + Math.round(offset/file.size*100) + "%")
    const res = await fetch(base + "/parts/" + id + "/" + n,{method:"PUT",body:file.slice(offset,offset+uploadChunk)})
    if (!res.ok) throw Error((await res.json().catch(()=>null))?.error || "分块上传失败，请重试。")
  }
}
export async function uploadOfficeFile(base:string,file:File,kind:FileKind,title:string,progress?:(message:string)=>void) {
  const uploadId = crypto.randomUUID().replaceAll("-","")
  await uploadOfficeParts(base,file,uploadId,progress)
  progress?.("校验文件与录音时长…")
  const reply = await fetch(base + "/files",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({uploadId,size:file.size,kind,title})})
  const result = await reply.json()
  if (!reply.ok) throw Error(result.error || "文件保存失败。")
  return result as {id:string}
}
