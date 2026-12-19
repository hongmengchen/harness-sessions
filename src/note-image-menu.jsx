import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {Copy,Check} from 'lucide-react'

const asset=/^assets\/[a-f0-9]{64}\.(png|jpeg|webp)$/
const dataImage=/^data:image\/(png|jpeg|webp);base64,/
const maxPixels=64*1024*1024,maxBytes=32*1024*1024

async function pngData(image,url){
  if(!image.isConnected||!image.complete||!image.naturalWidth||!image.naturalHeight||image.currentSrc!==url)throw Error('图片不可用')
  const width=image.naturalWidth,height=image.naturalHeight
  if(width>16384||height>16384||width*height>maxPixels)throw Error('图片尺寸过大')
  const match=dataImage.exec(url)
  if(!match)throw Error('图片不可用')
  if(match[1]==='png')return url.slice(match[0].length)
  const canvas=document.createElement('canvas')
  canvas.width=width;canvas.height=height
  const context=canvas.getContext('2d')
  if(!context)throw Error('图片不可用')
  context.drawImage(image,0,0)
  const blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error('图片转换失败')),'image/png'))
  if(blob.size>maxBytes)throw Error('图片过大')
  const data=await new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(reader.result)
    reader.onerror=()=>reject(Error('图片读取失败'))
    reader.readAsDataURL(blob)
  })
  if(typeof data!=='string'||!data.startsWith('data:image/png;base64,'))throw Error('图片转换失败')
  return data.slice('data:image/png;base64,'.length)
}

export function useNoteImageMenu(session,scope){
  const [menu,setMenu]=useState(null)
  const panel=useRef(null),serial=useRef(0),timer=useRef(null),latest=useRef(scope)
  latest.current=scope
  function close(){serial.current++;clearTimeout(timer.current);setMenu(null)}
  function dismissWithEscape(event){
    if(event.key!=='Escape')return
    event.preventDefault();event.stopPropagation();close()
    if(menu?.image.isConnected)menu.image.focus({preventScroll:true})
  }
  useEffect(()=>{close()},[scope])
  useEffect(()=>()=>{serial.current++;clearTimeout(timer.current)},[])
  useLayoutEffect(()=>{
    if(!menu)return
    const outside=e=>{if(!panel.current?.contains(e.target))close()}
    const key=e=>dismissWithEscape(e)
    const changed=()=>close()
    document.addEventListener('pointerdown',outside,true)
    document.addEventListener('keydown',key,true)
    document.addEventListener('scroll',changed,true)
    window.addEventListener('resize',changed)
    window.addEventListener('blur',changed)
    return ()=>{
      document.removeEventListener('pointerdown',outside,true)
      document.removeEventListener('keydown',key,true)
      document.removeEventListener('scroll',changed,true)
      window.removeEventListener('resize',changed)
      window.removeEventListener('blur',changed)
    }
  },[menu?.id])
  useLayoutEffect(()=>{
    if(!menu||!panel.current)return
    const element=panel.current,rect=element.getBoundingClientRect()
    element.style.left=Math.max(4,Math.min(menu.x,innerWidth-rect.width-4))+'px'
    element.style.top=Math.max(4,Math.min(menu.y,innerHeight-rect.height-4))+'px'
    element.querySelector('button')?.focus({preventScroll:true})
  },[menu?.id])
  function open(event){
    const image=event.target
    if(!(image instanceof HTMLImageElement)||!asset.test(image.dataset.noteImage||'')||
       !dataImage.test(image.currentSrc)||!image.naturalWidth)return
    event.preventDefault();event.stopPropagation()
    clearTimeout(timer.current)
    const id=++serial.current,rect=image.getBoundingClientRect()
    setMenu({id,image,src:image.dataset.noteImage,url:image.currentSrc,scope,
      session:{provider:session.provider,id:session.id,title:session.title,workspace:session.workspace},
      x:event.clientX||rect.left,y:event.clientY||rect.bottom,status:'ready'})
  }
  async function copy(){
    if(!menu||menu.status==='copying')return
    const current=menu
    setMenu(value=>value?.id===current.id?{...value,status:'copying'}:value)
    try{
      const data=await pngData(current.image,current.url)
      if(serial.current!==current.id||latest.current!==current.scope||!current.image.isConnected||current.image.currentSrc!==current.url)return
      await window.desk.invoke('note-copy-image',current.session,current.src,data)
      if(serial.current!==current.id)return
      setMenu(value=>value?.id===current.id?{...value,status:'copied'}:value)
      timer.current=setTimeout(close,1200)
    }catch(error){
      if(serial.current!==current.id)return
      const message=/尺寸过大|图片过大/.test(error.message)?'图片过大，无法复制':/操作未授权|链接无效/.test(error.message)?'请更新 HD 或会话工具后重试':'复制失败，请重试'
      setMenu(value=>value?.id===current.id?{...value,status:'error',message}:value)
    }
  }
  const popup=menu&&createPortal(<div ref={panel} className="note-image-menu" role="menu" aria-label="图片操作" onKeyDown={dismissWithEscape}>
    <button type="button" role="menuitem" disabled={menu.status==='copying'} onClick={copy}>
      {menu.status==='copied'?<Check size={15}/>:<Copy size={15}/>} {menu.status==='copied'?'已复制':menu.status==='copying'?'正在复制…':'复制图片'}
    </button>
    {menu.status==='error'&&<span role="alert">{menu.message}</span>}
  </div>,document.body)
  return {open,popup}
}
