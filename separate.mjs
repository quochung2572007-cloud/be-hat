// MDX-Net Voc FT uses 7680-point transforms, not a power of two.
// Pack stereo channels into the real and imaginary parts of one FFT.
const size=7680, hop=1024, frames=256, bins=3072
const block=hop*(frames-1), overlap=32*hop, step=block-overlap
const window=Float32Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/size))
const cos=Float32Array.from({length:size},(_,i)=>Math.cos(2*Math.PI*i/size))
const sin=Float32Array.from({length:size},(_,i)=>Math.sin(2*Math.PI*i/size))
const rev=Uint16Array.from({length:512},(_,i)=>parseInt(i.toString(2).padStart(9,'0').split('').reverse().join(''),2))
const a=new Float32Array(size),b=new Float32Array(size)

export function transform(real,imag,inverse=false){
  for(let r=0;r<15;r++){
    const base=r*512
    for(let i=0;i<512;i++){
      const j=r+15*rev[i]
      a[base+i]=real[j]
      b[base+i]=inverse?-imag[j]:imag[j]
    }
    for(let width=2;width<=512;width*=2){
      const half=width/2
      for(let start=base;start<base+512;start+=width){
        for(let i=0;i<half;i++){
          const j=start+i,k=j+half,t=i*size/width
          const x=a[k]*cos[t]+b[k]*sin[t],y=b[k]*cos[t]-a[k]*sin[t]
          a[k]=a[j]-x
          b[k]=b[j]-y
          a[j]+=x
          b[j]+=y
        }
      }
    }
  }
  for(let i=0;i<size;i++){
    let x=0,y=0,t=0
    for(let r=0;r<15;r++){
      const j=r*512+(i&511)
      x+=a[j]*cos[t]+b[j]*sin[t]
      y+=b[j]*cos[t]-a[j]*sin[t]
      t+=i
      if(t>=size)t-=size
    }
    real[i]=inverse?x/size:x
    imag[i]=inverse?-y/size:y
  }
}

export async function runtime(progress,fast=false){
  const gpu=await navigator.gpu?.requestAdapter({powerPreference:'high-performance'}).catch(()=>null)
  progress('Đang tải mô hình tách giọng · khoảng '+(fast?(gpu?60:50):(gpu?90:75))+' MB')
  const ort=gpu?await import('./ort.webgpu.min.mjs'):await import('./ort.wasm.min.mjs')
  ort.env.wasm.numThreads=self.crossOriginIsolated?Math.min(4,navigator.hardwareConcurrency||1):1
  ort.env.wasm.wasmPaths=new URL('./',import.meta.url).href
  if(gpu)ort.env.webgpu.adapter=gpu
  return {ort,gpu}
}

async function loadNet(progress){
  const {ort,gpu}=await runtime(progress)
  const url=new URL('./vocals.onnx',import.meta.url).href
  const create=provider=>ort.InferenceSession.create(url,{executionProviders:[provider],enableMemPattern:false})
  let net,device='CPU'
  if(gpu){
    try{
      net=await create('webgpu')
      device='GPU'
    }catch{progress('Chuyển sang xử lý bằng CPU…')}
  }
  if(!net)net=await create('wasm')
  return {ort,net,create,device}
}

export async function separate(channels,progress,onPreview){
  let {ort,net,create,device}=await loadNet(progress)
  const length=channels[0].length
  const vocals=channels.map(()=>new Float32Array(length))
  const real=new Float32Array(size),imag=new Float32Array(size)
  const inputs=Array.from({length:device==='GPU'?2:1},()=>
    new ort.Tensor('float32',new Float32Array(4*bins*frames),[1,4,bins,frames]))
  // Each block includes both endpoint frames, so 32 hops share 33 frames.
  const shared=frames-step/hop
  const margin=Math.ceil(size/(2*hop))
  function prepare(base,features,previous){
    if(previous){
      for(let row=0;row<4*bins;row++){
        const offset=row*frames
        features.set(previous.subarray(offset+frames-shared+margin,offset+frames-margin),offset+margin)
      }
    }
    for(let f=0;f<frames;f++){
      if(previous&&f>=margin&&f<shared-margin)continue
      const start=f*hop-size/2
      for(let i=0;i<size;i++){
        const pos=start+i
        const w=pos>=0&&pos<block?window[i]:0
        real[i]=(channels[0][base+pos]||0)*w
        imag[i]=(channels[1][base+pos]||0)*w
      }
      transform(real,imag)
      for(let k=3;k<bins;k++){
        const j=k*frames+f,mirror=size-k
        features[j]=(real[k]+real[mirror])*.5
        features[j+bins*frames]=(imag[k]-imag[mirror])*.5
        features[j+2*bins*frames]=(imag[k]+imag[mirror])*.5
        features[j+3*bins*frames]=(real[mirror]-real[k])*.5
      }
    }
  }
  try{
    let input=inputs[0]
    prepare(-overlap/2,input.data)
    for(let base=-overlap/2;base<length;base+=step){
      progress('Tách giọng · '+device+' · '+Math.max(0,Math.round(base/44100))+' / '+Math.round(length/44100)+' giây')
      const next=inputs.length===1?input:inputs[1-inputs.indexOf(input)]
      let result
      try{
        const pending=net.run({[net.inputNames[0]]:input})
        // Keep the GPU busy while the CPU prepares the next block.
        if(next!==input&&base+step<length)prepare(base+step,next.data,input.data)
        result=await pending
      }
      catch(error){
        if(device==='CPU')throw error
        progress('Chuyển sang xử lý bằng CPU…')
        await net.release()
        net=await create('wasm')
        device='CPU'
        result=await net.run({[net.inputNames[0]]:input})
      }
      const output=result[net.outputNames[0]]
      const data=output.data
      for(let f=0;f<frames;f++){
        const start=f*hop-size/2
        real.fill(0)
        imag.fill(0)
        real[0]=data[f]
        imag[0]=data[2*bins*frames+f]
        for(let k=1;k<bins;k++){
          const j=k*frames+f
          const leftReal=data[j],leftImag=data[j+bins*frames]
          const rightReal=data[j+2*bins*frames],rightImag=data[j+3*bins*frames]
          real[k]=leftReal-rightImag
          imag[k]=leftImag+rightReal
          real[size-k]=leftReal+rightImag
          imag[size-k]=rightReal-leftImag
        }
        transform(real,imag,true)
        for(let i=0;i<size;i++){
          const pos=start+i,index=base+pos
          if(index<0||index>=length||pos<0||pos>=block)continue
          let weight=1
          if(base> -overlap/2&&pos<overlap)weight=Math.sin(Math.PI*pos/(2*overlap))**2
          if(pos>=step)weight=Math.cos(Math.PI*(pos-step)/(2*overlap))**2
          const gain=window[i]*weight/2.8125
          vocals[0][index]+=real[i]*gain
          vocals[1][index]+=imag[i]*gain
        }
      }
      output.dispose()
      if(base+step<length&&next===input)prepare(base+step,next.data,input.data)
      input=next
      if(onPreview&&base===step-overlap/2&&length>25*44100)onPreview(vocals,base+step)
    }
    return vocals
  }finally{
    for(const tensor of inputs)tensor.dispose()
    await net.release()
  }
}
