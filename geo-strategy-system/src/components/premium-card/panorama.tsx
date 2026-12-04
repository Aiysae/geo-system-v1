"use client"
import { useEffect, useRef, useState } from "react"

// Project an equirectangular photo onto the visitor's view direction.
export function Panorama({src,title}:{src:string;title:string}) {
  const canvas=useRef<HTMLCanvasElement>(null), [fallback,setFallback]=useState(false)
  useEffect(()=>{
    const c=canvas.current, gl=c?.getContext("webgl",{antialias:false})
    if(!c||!gl){setFallback(true);return}
    const program=gl.createProgram()!, shaders:WebGLShader[]=[]
    function shader(kind:number,programText:string){
      const sh=gl!.createShader(kind)!;shaders.push(sh);gl!.shaderSource(sh,programText);gl!.compileShader(sh);gl!.attachShader(program,sh)
    }
    shader(gl.VERTEX_SHADER,"attribute vec2 pos;varying vec2 uv;void main(){uv=pos;gl_Position=vec4(pos,0.,1.);}")
    shader(gl.FRAGMENT_SHADER,`precision mediump float; varying vec2 uv;uniform sampler2D pano;uniform float aspect;uniform vec2 angle;
      void main(){vec3 d=normalize(vec3(uv.x*aspect,uv.y,1.2));float cp=cos(angle.y),sp=sin(angle.y);
      vec3 r=vec3(d.x,cp*d.y+sp*d.z,-sp*d.y+cp*d.z);
      float lon=atan(r.x,r.z)+angle.x;gl_FragColor=texture2D(pano,vec2(fract(lon/6.2831853+.5),.5-asin(clamp(r.y,-1.,1.))/3.1415926));}`)
    gl.linkProgram(program);gl.useProgram(program)
    const buf=gl.createBuffer(),tex=gl.createTexture()
    gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW)
    const pos=gl.getAttribLocation(program,"pos");gl.enableVertexAttribArray(pos);gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0)
    gl.bindTexture(gl.TEXTURE_2D,tex)
    for(const param of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,param,gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
    let x=0,y=0,ready=false,stopped=false,drag:{x:number;y:number}|null=null
    const render=()=>{if(!ready||stopped)return;c.width=Math.max(1,c.clientWidth);c.height=Math.max(1,c.clientHeight);gl.viewport(0,0,c.width,c.height)
      gl.uniform2f(gl.getUniformLocation(program,"angle"),x,y);gl.uniform1f(gl.getUniformLocation(program,"aspect"),c.width/c.height);gl.drawArrays(gl.TRIANGLE_STRIP,0,4)}
    const img=new Image();img.onload=()=>{if(stopped)return
      const max=gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;let texture:TexImageSource=img
      if(img.width>max||img.height>max){const tile=document.createElement("canvas"),s=max/Math.max(img.width,img.height);tile.width=Math.max(1,Math.floor(img.width*s));tile.height=Math.max(1,Math.floor(img.height*s));tile.getContext("2d")!.drawImage(img,0,0,tile.width,tile.height);texture=tile}
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,texture);if(gl.getError()!==gl.NO_ERROR){setFallback(true);return}ready=true;render()};img.onerror=()=>!stopped&&setFallback(true);img.src=src
    const down=(e:PointerEvent)=>{drag={x:e.clientX,y:e.clientY};c.setPointerCapture(e.pointerId)}
    const move=(e:PointerEvent)=>{if(!drag)return;x-=(e.clientX-drag.x)*.005;y=Math.max(-1.45,Math.min(1.45,y+(e.clientY-drag.y)*.005));drag={x:e.clientX,y:e.clientY};render()}
    const up=()=>{drag=null}
    const key=(e:KeyboardEvent)=>{if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;e.preventDefault();x+=e.key==="ArrowRight"?.16:e.key==="ArrowLeft"?-.16:0;y=Math.max(-1.45,Math.min(1.45,y+(e.key==="ArrowUp"?.13:e.key==="ArrowDown"?-.13:0)));render()}
    c.addEventListener("pointerdown",down);c.addEventListener("pointermove",move);c.addEventListener("pointerup",up);c.addEventListener("pointercancel",up);c.addEventListener("keydown",key)
    const res=new ResizeObserver(render);res.observe(c)
    return()=>{stopped=true;res.disconnect();c.removeEventListener("pointerdown",down);c.removeEventListener("pointermove",move);c.removeEventListener("pointerup",up);c.removeEventListener("pointercancel",up);c.removeEventListener("keydown",key)
      gl.deleteTexture(tex);gl.deleteBuffer(buf);gl.deleteProgram(program);shaders.forEach(s=>gl.deleteShader(s))}
  },[src])
  return fallback?<a href={src} target="_blank" rel="noreferrer" className="underline">打开全景原图</a>:<><canvas ref={canvas} tabIndex={0} aria-label={title+"，拖动或使用方向键环视"} className="h-52 w-full touch-none cursor-grab rounded bg-slate-100"/><p className="text-xs text-slate-500">拖动或使用方向键环视</p></>
}
