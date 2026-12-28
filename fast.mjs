import {runtime} from './separate.mjs?v=2'

// Spleeter 2-stem models use 512 frames of stereo magnitudes below 11 kHz.
const size=4096,hop=1024,bins=1024,frames=512
const overlap=32,step=frames-overlap,plane=frames*bins
const window=Float32Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/size))
const cos=Float32Array.from({length:size/2},(_,i)=>Math.cos(2*Math.PI*i/size))
const sin=Float32Array.from({length:size/2},(_,i)=>Math.sin(2*Math.PI*i/size))
const reverse=Uint16Array.from({length:size},(_,i)=>parseInt(i.toString(2).padStart(12,'0').split('').reverse().join(''),2))

export function fft(real,imag,inverse=false){
  for(let i=0;i<size;i++){
    const j=reverse[i]
    if(j>i){
      const x=real[i],y=imag[i]
      real[i]=real[j]
      imag[i]=imag[j]
      real[j]=x
      imag[j]=y
    }
  }
  for(let width=2;width<=size;width*=2){
    const half=width/2
    for(let start=0;start<size;start+=width){
      for(let i=0;i<half;i++){
        const j=start+i,k=j+half,t=i*size/width
        const s=inverse?-sin[t]:sin[t]
        const x=real[k]*cos[t]+imag[k]*s,y=imag[k]*cos[t]-real[k]*s
        real[k]=real[j]-x
        imag[k]=imag[j]-y
        real[j]+=x
        imag[j]+=y
      }
    }
  }
}

async function loadModels(ort,provider){
  const models=[]
  try{
    for(const name of ['vocals','accompaniment']){
      const url=new URL('./spleeter-'+name+'.onnx',import.meta.url).href
      models.push(await ort.InferenceSession.create(url,{executionProviders:[provider]}))
    }
    return models
  }catch(error){
    await Promise.all(models.map(m=>m.release()))
    throw error
  }
}

async function predict(models,input){
  const outputs=[]
  try{
    for(const model of models){
      const result=await model.run({[model.inputNames[0]]:input})
      outputs.push(result[model.outputNames[0]])
    }
    const vocals=outputs[0].data,music=outputs[1].data
    // A shared stereo mask keeps the voice centered when the two estimates differ.
    const mask=new Float32Array(plane)
    for(let i=0;i<plane;i++){
      const v=vocals[i]**2+vocals[i+plane]**2
      const m=music[i]**2+music[i+plane]**2
      mask[i]=v/(v+m+1e-10)
    }
    return mask
  }finally{
    for(const output of outputs)output.dispose()
  }
}

export async function fastSeparate(channels,progress,onPreview){
  const {ort,gpu}=await runtime(progress,true)
  let device=gpu?'GPU':'CPU'
  let models
  async function fallback(){
    progress('Chuyển sang xử lý bằng CPU…')
    device='CPU'
    if(models)await Promise.all(models.map(model=>model.release()))
    models=await loadModels(ort,'wasm')
  }
  try{models=await loadModels(ort,gpu?'webgpu':'wasm')}
  catch(error){
    if(!gpu)throw error
    await fallback()
  }
  const length=channels[0].length
  const vocals=channels.map(()=>new Float32Array(length))
  const real=new Float32Array(size),imag=new Float32Array(size)
  const spectrum=new Float32Array(plane*4)
  const magnitudes=new Float32Array(plane*2)
  const input=new ort.Tensor('float32',magnitudes,[2,1,frames,bins])
  try{
    for(let start=0;start*hop<length;start+=step){
      progress('Tách giọng nhanh · '+device+' · '+Math.round(start*hop/44100)+' / '+Math.round(length/44100)+' giây')
      const count=Math.min(frames,Math.ceil(length/hop)-start+2)
      magnitudes.fill(0)
      for(let frame=0;frame<count;frame++){
        const position=(start+frame)*hop-size/2
        for(let i=0;i<size;i++){
          real[i]=(channels[0][position+i]||0)*window[i]
          imag[i]=(channels[1][position+i]||0)*window[i]
        }
        fft(real,imag)
        for(let k=0;k<bins;k++){
          const j=frame*bins+k,mirror=(size-k)%size
          const a=(real[k]+real[mirror])*.5,b=(imag[k]-imag[mirror])*.5
          const c=(imag[k]+imag[mirror])*.5,d=(real[mirror]-real[k])*.5
          spectrum[j]=a
          spectrum[j+plane]=b
          spectrum[j+plane*2]=c
          spectrum[j+plane*3]=d
          magnitudes[j]=Math.sqrt(a*a+b*b)
          magnitudes[j+plane]=Math.sqrt(c*c+d*d)
        }
      }
      let mask
      try{mask=await predict(models,input)}
      catch(error){
        if(device==='CPU')throw error
        await fallback()
        mask=await predict(models,input)
      }
      // Estimate voice presence from energy in the singing band. Smoothing
      // across adjacent frames keeps quiet attacks from being gated off.
      const presence=new Float32Array(count)
      for(let frame=0;frame<count;frame++){
        let total=0,voice=0
        for(let k=14;k<418;k++){
          const j=frame*bins+k
          const power=magnitudes[j]**2+magnitudes[j+plane]**2
          total+=power
          voice+=power*mask[j]
        }
        presence[frame]=Math.sqrt(voice/(total+1e-9))
      }
      for(let frame=0;frame<count;frame++){
        let strength=0,weightSum=0,nearby=0
        for(let f=Math.max(0,frame-3);f<=Math.min(count-1,frame+3);f++){
          const weight=4-Math.abs(f-frame)
          strength+=presence[f]*weight
          nearby=Math.max(nearby,presence[f])
          weightSum+=weight
        }
        const active=Math.max(0,Math.min(1,(.65*strength/weightSum+.35*nearby-.055)/.22))
        const position=(start+frame)*hop-size/2
        real.fill(0)
        imag.fill(0)
        for(let k=0;k<bins;k++){
          const j=frame*bins+k
          const before=frame?mask[j-bins]:mask[j]
          const after=frame+1<count?mask[j+bins]:mask[j]
          const estimate=.6*mask[j]+.2*(before+after)
          // Use a gentler magnitude mask in the vocal band so weak syllables
          // survive separation. Keep the stronger bass rejection.
          const blend=Math.min(1,Math.max(0,(k*44100/size-105)/100))
          const base=estimate+blend*(Math.sqrt(estimate)-estimate)
          const certainty=Math.min(1,Math.max(0,(base-.07)/.5))
          // Retain the strong vocal bins and gently suppress diffuse leakage.
          const lift=active*(.36*certainty-.12*(1-certainty))
          const gain=Math.min(1,base*(.62+.38*active)*(1+lift))
          const a=spectrum[j]*gain,b=spectrum[j+plane]*gain
          const c=spectrum[j+plane*2]*gain,d=spectrum[j+plane*3]*gain
          real[k]=a-d
          imag[k]=b+c
          if(k){
            real[size-k]=a+d
            imag[size-k]=c-b
          }
        }
        fft(real,imag,true)
        let weight=1
        if(start&&frame<overlap)weight=Math.sin(Math.PI*frame/(2*overlap))**2
        if(start+step<length/hop&&frame>=step)weight=Math.cos(Math.PI*(frame-step)/(2*overlap))**2
        for(let i=0;i<size;i++){
          const index=position+i
          if(index<0||index>=length)continue
          const gain=window[i]*weight/(size*1.5)
          vocals[0][index]+=real[i]*gain
          vocals[1][index]+=imag[i]*gain
        }
      }
      if(onPreview&&start===0&&length>25*44100)onPreview(vocals,10*44100)
    }
    return vocals
  }finally{
    input.dispose()
    await Promise.all(models.map(m=>m.release()))
  }
}
