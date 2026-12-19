const limit=32*1024*1024,maxPixels=64*1024*1024
const signature=Buffer.from('89504e470d0a1a0a','hex')

// Only a bounded PNG is allowed across the native clipboard boundary.
function pngBytes(value){
  if(typeof value!=='string'||!value||value.length>Math.ceil(limit/3)*4||
     value.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw Error('图片数据无效或过大')
  const bytes=Buffer.from(value,'base64')
  if(bytes.length>limit||bytes.length<33||bytes.toString('base64')!==value||
     !bytes.subarray(0,8).equals(signature)||bytes.readUInt32BE(8)!==13||
     bytes.toString('ascii',12,16)!=='IHDR')throw Error('图片数据无效或过大')
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20)
  if(!width||!height||width>16384||height>16384||width*height>maxPixels)throw Error('图片尺寸过大')
  return {bytes,width,height}
}
async function copyImage(value,{clipboard,ClipboardItem,nativeImage}){
  const {bytes,width,height}=pngBytes(value)
  const image=nativeImage.createFromBuffer(bytes)
  const size=image.getSize()
  if(image.isEmpty()||size.width!==width||size.height!==height)throw Error('图片无法解码')
  await clipboard.write([new ClipboardItem({'image/png':new Blob([bytes],{type:'image/png'})})])
}
module.exports={copyImage,pngBytes}
