import {makeMix} from './harmony.mjs'
import {separate} from './separate.mjs'
import {fastSeparate} from './fast.mjs'

const progress=message=>postMessage({message})
function sendMix(type,mix){
  postMessage({[type]:mix},mix.tracks.flatMap(t=>[t.pcm.buffer,t.peaks.buffer]))
}
self.onmessage=async({data:{channels,config,cached}})=>{
  try{
    let voice=channels
    if(cached){
      progress('Dùng lại giọng đã tách')
      voice=channels.map((channel,c)=>channel.map((_,i)=>cached[i*2+c]/32767))
    }else if(config.separate){
      const split=config.fast?fastSeparate:separate
      voice=await split(channels,progress,(vocals,length)=>{
        const portion=samples=>samples.map(c=>c.subarray(0,length))
        const preview=makeMix(portion(channels),portion(vocals),config,()=>{})
        preview.fast=config.fast
        sendMix('preview',preview)
      })
    }
    const mix=makeMix(channels,voice,config,progress)
    mix.fast=config.fast
    sendMix('result',mix)
  }catch(error){
    console.error(error)
    postMessage({error:'Không xử lý được bản thu. Hãy thử đoạn ngắn hơn hoặc tắt tách giọng.'})
  }
}
