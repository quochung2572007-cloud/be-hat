// MDX-Net Voc FT uses 7680-point transforms, not a power of two.
// Split into 15 FFTs of length 512, then combine their bins using the DFT.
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

async function loadNet(progress){
  const gpu=Boolean(navigator.gpu && await navigator.gpu.requestAdapter().catch(()=>null))
  progress('Đang tải mô hình tách giọng · khoảng '+(gpu?90:75)+' MB')
  const ort=gpu?await import('./ort.webgpu.min.mjs'):await import('./ort.wasm.min.mjs')
  ort.env.wasm.numThreads=self.crossOriginIsolated?Math.min(4,navigator.hardwareConcurrency||1):1
  ort.env.wasm.wasmPaths=new URL('./',import.meta.url).href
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

export async function separate(channels,progress){
  let {ort,net,create,device}=await loadNet(progress)
  const length=channels[0].length
  const vocals=channels.map(()=>new Float32Array(length))
  const real=new Float32Array(size),imag=new Float32Array(size)
  const features=new Float32Array(4*bins*frames)
  const input=new ort.Tensor('float32',features,[1,4,bins,frames])
  try{
    for(let base=-overlap/2;base<length;base+=step){
      progress('Tách giọng · '+device+' · '+Math.max(0,Math.round(base/44100))+' / '+Math.ceil(length/44100)+' giây')
      for(let c=0;c<2;c++){
        const samples=channels[c]
        for(let f=0;f<frames;f++){
          const start=f*hop-size/2
          imag.fill(0)
          for(let i=0;i<size;i++){
            const pos=start+i
            real[i]=pos>=0&&pos<block?(samples[base+pos]||0)*window[i]:0
          }
          transform(real,imag)
          for(let k=3;k<bins;k++){
            const j=(c*2*bins+k)*frames+f
            features[j]=real[k]
            features[j+bins*frames]=imag[k]
          }
        }
      }
      let result
      try{result=await net.run({[net.inputNames[0]]:input})}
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
      for(let c=0;c<2;c++){
        const samples=vocals[c]
        for(let f=0;f<frames;f++){
          const start=f*hop-size/2
          real.fill(0)
          imag.fill(0)
          for(let k=0;k<bins;k++){
            const j=(c*2*bins+k)*frames+f
            real[k]=data[j]
            imag[k]=data[j+bins*frames]
            if(k){
              real[size-k]=real[k]
              imag[size-k]=-imag[k]
            }
          }
          transform(real,imag,true)
          for(let i=0;i<size;i++){
            const pos=start+i,index=base+pos
            if(index<0||index>=length||pos<0||pos>=block)continue
            let weight=1
            if(base> -overlap/2&&pos<overlap)weight=Math.sin(Math.PI*pos/(2*overlap))**2
            if(pos>=step)weight=Math.cos(Math.PI*(pos-step)/(2*overlap))**2
            samples[index]+=real[i]*window[i]*weight/2.8125
          }
        }
      }
      output.dispose()
    }
    return vocals
  }finally{
    input.dispose()
    await net.release()
  }
}
