import {makeMix} from './harmony.mjs'
import {separate} from './separate.mjs'

const progress=message=>postMessage({message})
self.onmessage=async({data:{channels,config,cached}})=>{
  try{
    let voice=channels
    if(cached){
      progress('Dùng lại giọng đã tách')
      voice=channels.map((channel,c)=>channel.map((_,i)=>cached[i*2+c]/32767))
    }else if(config.separate)voice=await separate(channels,progress)
    const result=makeMix(channels,voice,config,progress)
    postMessage({result},result.tracks.flatMap(t=>[t.pcm.buffer,t.peaks.buffer]))
  }catch(error){
    console.error(error)
    postMessage({error:'Không xử lý được bản thu. Hãy thử đoạn ngắn hơn hoặc tắt tách giọng.'})
  }
}
