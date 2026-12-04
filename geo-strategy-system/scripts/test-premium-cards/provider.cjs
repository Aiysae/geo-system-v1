/* eslint-disable @typescript-eslint/no-require-imports -- Disposable Next preload; no external messages or model calls. */
const fs=require("node:fs")
const local=globalThis.fetch
const log=(type,value="")=>fs.appendFileSync("card-provider.jsonl",JSON.stringify({type,value})+"\n")
const answer=content=>Response.json({choices:[{message:{role:"assistant",content:JSON.stringify(content)},finish_reason:"stop"}],usage:{prompt_tokens:50,completion_tokens:25,total_tokens:75}})
globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input))
  if (["127.0.0.1","localhost","[::1]"].includes(url.hostname)) return local(input,init)
  if (url.hostname==="speech.fixture.invalid") {
    if(fs.existsSync("card-local-speech-active")){
      const port=fs.readFileSync("card-local-speech-port","utf8").trim()
      if(!/^\d{1,5}$/.test(port))throw Error("invalid local fixture port")
      return local("http://127.0.0.1:"+port+url.pathname,init)
    }
    const req=new Request(input,init)
    if(req.headers.get("authorization")!=="Bearer synthetic-only")throw Error("missing speech credentials")
    if(url.pathname.endsWith("/audio/transcriptions")) {
      const f=(await req.formData()).get("file"),b=Buffer.from(await f.arrayBuffer());if(b.toString("ascii",0,4)!=="RIFF")throw Error("bad audio")
      log("asr",b.length);return Response.json({text:b.length<100000?"请给我产品报价单":"会议决定下周核对探针标签，由李工跟进。"})
    }
    if(url.pathname.endsWith("/audio/speech")){const {input:text}=await req.json();log("tts",text)
      if(fs.existsSync("card-tts-failure"))return Response.json({error:"synthetic failure"},{status:503})
      return new Response(fs.readFileSync("short.wav"),{headers:{"content-type":"audio/wav"}})}
  }
  if (url.hostname!=="dashscope.aliyuncs.com"||!url.pathname.endsWith("/chat/completions"))throw Error("external network disabled in employee fixture")
  const {messages}=await new Request(input,init).json(),u=JSON.parse(messages.find(m=>m.role==="user").content)
  if(u.sources){log("qa",u);return answer({quotes:u.sources.slice(0,1).map(s=>({source:s.source,text:s.text}))})}
  if(u.brief){log("slides",u);return answer({slides:[{title:u.title,bullets:[u.brief]},{title:"核对步骤",bullets:["逐项核验批次标签","复核后登记结果"]}]})}
  if(u.text){log("recap");return answer({summary:"核验品牌资料和探针标签。",decisions:["下周核对探针标签。"],actions:["李工负责跟进。"]})}
  throw Error("unexpected fixture call")
}
