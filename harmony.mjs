import {fft} from './fast.mjs?v=6'

const rate=44100, hop=441
const scales=[[0,2,4,5,7,9,11],[0,2,3,5,7,8,10]]
const profiles=[[6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
  [6.33,2.68,3.52,5.38,2.6,3.53,2.54,4.75,3.98,2.69,3.34,3.17]]

export function peaks(samples,channels=1){
  const values=new Float32Array(Math.ceil(samples.length/(882*channels)))
  for(let i=0;i<samples.length;i++){
    const index=Math.floor(i/(882*channels))
    values[index]=Math.max(values[index],Math.abs(samples[i]))
  }
  return values
}

// YIN on a 14.7 kHz signal. Use a fixed comparison window for every lag.
function pitch(mono,progress){
  const signal=new Float32Array(Math.ceil(mono.length/3)+800)
  for(let i=0;i<mono.length;i+=3)signal[400+i/3]=(mono[i]+(mono[i+1]||0)+(mono[i+2]||0))/3
  const count=Math.ceil(mono.length/hop)
  const midi=new Float32Array(count),rms=new Float32Array(count)
  const candidates=[]
  const difference=new Float32Array(202)
  let maximum=0
  for(let f=0;f<count;f++){
    if(f%200===0)progress('Đo cao độ · '+Math.floor(f/100)+' giây')
    const start=400+f*147-300
    let energy=0
    for(let i=0;i<400;i++)energy+=signal[start+i]**2
    rms[f]=Math.sqrt(energy/400)
    maximum=Math.max(maximum,rms[f])
    const choices=[]
    candidates.push(choices)
    if(rms[f]<.001)continue
    let sum=0
    for(let d=1;d<=200;d++){
      let value=0
      for(let i=start;i<start+400;i++){
        const delta=signal[i]-signal[i+d]
        value+=delta*delta
      }
      sum+=value
      difference[d]=value*d/(sum+1e-12)
      if(d<19||difference[d-1]>difference[d]||difference[d-1]>difference[d-2])continue
      const lag=d-1,best=difference[lag]
      if(best>.4)continue
      const left=difference[lag-1],right=difference[lag+1]
      const period=lag+.5*(left-right)/Math.max(.00001,left+right-2*best)
      const note=69+12*Math.log2(14700/(440*period))
      choices.push({note,cost:best+.012*Math.log2(period/18)})
    }
  }
  // Follow a pitch path across the phrase instead of selecting a new octave
  // independently at every frame. Silence can still break the path.
  for(let f=0;f<count;f++){
    const options=candidates[f]
    if(rms[f]<maximum*.011)options.length=0
    options.push({note:0,cost:.32})
    for(const current of options){
      if(!f)continue
      let best=Infinity
      for(const previous of candidates[f-1]){
        const distance=Math.abs(current.note-previous.note)
        const penalty=!current.note||!previous.note?(distance ? .12 : 0):Math.min(.55,distance*.045)
        const cost=previous.cost+penalty
        if(cost<best){
          best=cost
          current.parent=previous
        }
      }
      current.cost+=best
    }
  }
  let choice=candidates[count-1].reduce((a,b)=>a.cost<b.cost?a:b)
  for(let f=count-1;f>=0;f--){
    midi[f]=choice.note
    choice=choice.parent
  }
  const smoothed=midi.slice()
  for(let i=2;i<count-2;i++){
    const neighbors=Array.from(midi.subarray(i-2,i+3)).filter(Boolean).sort((a,b)=>a-b)
    if(neighbors.length<3)continue
    const center=neighbors[Math.floor(neighbors.length/2)]
    if(!midi[i]||Math.abs(Math.abs(midi[i]-center)-12)<1.5)smoothed[i]=center
  }
  // Bridge brief tracking losses inside a note, leaving breaths and rests silent.
  for(let i=1;i<count;i++){
    if(smoothed[i])continue
    const start=i
    while(i<count&&!smoothed[i])i++
    if(i===count||i-start>8||!smoothed[start-1]||Math.abs(smoothed[i]-smoothed[start-1])>2.5)continue
    const floor=Math.max(.001,Math.min(rms[start-1],rms[i])*.12)
    if(rms.subarray(start,i).some(value=>value<floor))continue
    for(let j=start;j<i;j++)smoothed[j]=smoothed[start-1]+(smoothed[i]-smoothed[start-1])*(j-start+1)/(i-start+1)
  }
  // Remove isolated pitch spikes without flattening sustained vibrato.
  for(let i=1;i<count-1;i++){
    if(!smoothed[i-1]||!smoothed[i]||!smoothed[i+1])continue
    const midpoint=(smoothed[i-1]+smoothed[i+1])*.5
    if(Math.abs(smoothed[i-1]-smoothed[i+1])<1.5&&Math.abs(smoothed[i]-midpoint)>1.5)smoothed[i]=midpoint
  }
  // Very short octave jumps are usually harmonics picked up during a
  // consonant. Use the longer surrounding note to set pulse spacing.
  for(let f=1;f<smoothed.length;f++){
    if(!smoothed[f])continue
    const start=f
    const note=smoothed[f]
    while(f<smoothed.length&&smoothed[f]&&Math.abs(smoothed[f]-note)<2)f++
    if(f-start>6)continue
    const before=smoothed[start-1],after=smoothed[f]
    const neighbor=after||before
    if(!neighbor||Math.abs(Math.abs(note-neighbor)-12)>1.5)continue
    if(before&&after&&Math.abs(before-after)>2)continue
    for(let j=start;j<f;j++)smoothed[j]+=12*Math.sign(neighbor-note)
  }
  return {midi:smoothed,rms}
}

// Follow sustained pitches in the backing at 200 ms intervals. Sub-bin peak
// interpolation separates adjacent notes better than rounding FFT bins.
function accompaniment(backing){
  const size=4096,step=20*hop
  const real=new Float32Array(size),imag=new Float32Array(size)
  const window=Float32Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/size))
  const bands=new Float32Array(96)
  const frames=[]
  for(let center=0;center<backing.length;center+=step){
    for(let i=0;i<size;i++)real[i]=(backing[center+i-size/2]||0)*window[i]
    imag.fill(0)
    fft(real,imag)
    for(let k=5;k<bands.length;k++)bands[k]=Math.hypot(real[k],imag[k])
    const notes=new Float32Array(12)
    let sum=0
    for(let k=6;k<bands.length-1;k++){
      const peak=bands[k],left=bands[k-1],right=bands[k+1]
      if(peak<.5||peak<=left||peak<=right)continue
      const frequency=(k+.5*(left-right)/(left+right-2*peak))*rate/size
      const note=69+12*Math.log2(frequency/440)
      const weight=peak*(1-1.6*Math.abs(note-Math.round(note)))
      notes[Math.round(note)%12]+=weight
      sum+=weight
    }
    if(sum>0)for(let i=0;i<12;i++)notes[i]/=sum
    frames.push(notes)
  }
  return frames
}

function estimate(midi,backingNotes){
  const hist=new Float32Array(12)
  let total=0
  for(const note of midi)if(note){
    hist[Math.round(note)%12]++
    total++
  }
  // Give a sustained chord and a sung note comparable weight. Avoid letting
  // a long instrumental intro override a clear vocal melody.
  if(backingNotes){
    const weight=Math.min(20,Math.max(1,total)/backingNotes.length)
    for(const notes of backingNotes)for(let i=0;i<12;i++){
      const value=notes[i]*weight
      hist[i]+=value
      total+=value
    }
  }
  const values=Array.from({length:24},(_,key)=>({
    key,score:hist.reduce((s,v,i)=>s+v*profiles[Math.floor(key/12)][(12+i-key%12)%12],0)
  })).sort((a,b)=>b.score-a.score)
  return {key:values[0].key,confidence:Math.min(100,Math.round(100*(values[0].score-values[1].score)/Math.max(250,total)))}
}

function shiftFor(note,track,key){
  if(track.mode==='fixed')return track.shift
  // A perfect fifth stays seven semitones above the lead, including on
  // scale degrees where a diatonic fifth would be diminished.
  if(track.id==='5-tren')return 7
  const scale=scales[Math.floor(key/12)]
  const root=key%12
  const tone=index=>root+12*Math.floor(index/7)+scale[(index%7+7)%7]
  let degree=Math.floor((note-root)/12)*7
  while(tone(degree+1)<note)degree++
  if(tone(degree+1)-note<note-tone(degree))degree++
  const steps=({3:2,5:4,8:7})[track.id[0]]*(track.id.endsWith('tren')?1:-1)
  return tone(degree+steps)-tone(degree)
}

function regions(mask,offset){
  const ranges=[]
  let first=-1
  for(let i=0;i<=mask.length;i++){
    if(mask[i]&&first<0)first=i
    if(!mask[i]&&first>=0){
      ranges.push([offset+first/100,offset+i/100])
      first=-1
    }
  }
  return ranges
}

// Use a stable note for interval decisions, keeping the original pitch
// contour for synthesis. Short pitch excursions within a held vowel should
// not trigger a different scale degree on every cycle of vibrato.
function noteCenters(midi){
  const centers=new Float32Array(midi.length)
  let held=0,last=-1
  for(let f=0;f<midi.length;f++){
    if(!midi[f])continue
    let sum=0,count=0
    for(let j=Math.max(0,f-8);j<=Math.min(midi.length-1,f+8);j++){
      if(midi[j]&&Math.abs(midi[j]-midi[f])<1.5){
        sum+=midi[j]
        count++
      }
    }
    const average=sum/count
    if(f-last>8||!held||Math.abs(average-held)>.68)held=Math.round(average)
    centers[f]=held
    last=f
  }
  return centers
}

function targets(midi,centers,track,key,config,backingNotes){
  const shifts=new Float32Array(midi.length),octaves=new Uint8Array(midi.length)
  for(let i=0;i<midi.length;i++){
    if(!midi[i])continue
    let current=key,adjust=0
    const time=config.start+i/100
    for(const edit of config.edits){
      if((edit.track==='all'||edit.track===track.id)&&time>=edit.start&&time<edit.end){
        if(edit.key!==-1)current=edit.key
        adjust=edit.shift
      }
    }
    let shift=shiftFor(centers[i],track,current)
    if(backingNotes&&track.mode==='scale'&&track.id[0]==='3'&&current===key&&config.key<0&&!config.edits.length){
      // Only override the scale when two adjacent observations agree on
      // the other third. A single drum hit or overtone should not flip it.
      const root=centers[i]
      const other=shift>0?7-shift:-7-shift
      const index=Math.round(i/20)
      const present=notes=>notes&&notes[(root+other+12)%12]>.18&&notes[(root+shift+12)%12]<.07
      if(present(backingNotes[index])&&(present(backingNotes[index-1])||present(backingNotes[index+1])))shift=other
    }
    shift+=adjust
    const note=centers[i]+shift
    const octave=Math.max(Math.ceil((track.low-note)/12),Math.min(0,Math.floor((track.high-note)/12)))
    shift+=octave*12
    if(note+octave*12<track.low||note+octave*12>track.high)continue
    shifts[i]=2**(shift/12)
    octaves[i]=octave!==0
  }
  // Choose one interval for a sustained note even if the accompaniment
  // briefly changes. Leave manually edited regions under the user's control.
  if(track.mode==='scale'&&track.id[0]==='3'&&!config.edits.length&&backingNotes){
    for(let first=0;first<shifts.length;){
      if(!shifts[first]||octaves[first]){
        first++
        continue
      }
      let end=first,agreement=0,alternative=0
      const initial=shifts[first]
      while(end<shifts.length&&centers[end]===centers[first]&&shifts[end]&&!octaves[end]){
        if(shifts[end]===initial)agreement++
        else alternative=shifts[end]
        end++
      }
      if(alternative)shifts.fill(agreement*2>=end-first?initial:alternative,first,end)
      first=end
    }
  }
  // Ease the transition between successive notes.
  if(track.mode==='scale'&&(track.id[0]==='3'||track.id==='5-duoi')&&!config.edits.length){
    const raw=shifts.slice()
    for(let f=0;f<raw.length;f++){
      if(!raw[f]||octaves[f])continue
      let total=0,count=0
      for(let j=Math.max(0,f-6);j<=Math.min(raw.length-1,f+6);j++){
        if(raw[j]&&!octaves[j]){
          total+=raw[j]
          count++
        }
      }
      shifts[f]=total/count
    }
  }
  return {shifts,octave:regions(octaves,config.start)}
}

// Keep unpitched consonants close to a sung note, but leave long pauses and
// notes excluded by the user's range silent.
function consonants(mono,midi,shifts,backing){
  const gain=new Float32Array(midi.length)
  const extend=(first,step,limit)=>{
    let distance=limit
    for(let f=first;f>=0&&f<midi.length;f+=step){
      if(midi[f]){
        distance=shifts[f]?0:limit
        continue
      }
      distance++
      if(distance<limit)gain[f]=Math.max(gain[f],Math.min(1,(limit-distance)/5))
    }
  }
  extend(0,1,15)
  extend(midi.length-1,-1,20)
  if(backing){
    // In a longer consonant cluster, the two tapers can leave a hole even
    // though the separated vocal is still strong. Only bridge a gap bounded
    // by two allowed notes, and use the signal ratio below to reject music.
    for(let f=1;f<midi.length;f++){
      if(midi[f]||!shifts[f-1])continue
      const start=f
      while(f<midi.length&&!midi[f])f++
      if(!shifts[f]||f-start>140)continue
      for(let j=start;j<f;j++)gain[j]=Math.max(gain[j],.55)
    }
    for(let f=0;f<gain.length;f++){
      if(midi[f])continue
      let voice=0,music=0
      for(let i=f*hop;i<Math.min(mono.length,(f+1)*hop);i++){
        voice+=mono[i]**2
        music+=backing[i]**2
      }
      // Attenuate low-level leakage during breaks in a backed recording.
      const ratio=Math.sqrt(voice/(music+1e-9))
      const presence=Math.min(1,Math.max(0,(ratio-.12)/.38))
      const strength=Math.min(1,Math.sqrt(voice/hop)/.018)
      gain[f]=Math.max(gain[f]*Math.min(1,ratio*16),presence*strength)
    }
  }
  return gain
}

// Keep successive pulses phase-aligned, following the actual waveform through
// vibrato and slides. The 10 ms pitch estimate alone cannot locate each pulse.
function nextPulse(mono,anchor,period){
  const predicted=Math.round(anchor+period)
  const radius=Math.round(period*.16)
  const width=Math.round(period*.45)
  if(anchor<width||predicted+radius+width>=mono.length)return predicted
  let best=-Infinity,position=predicted
  for(let offset=-radius;offset<=radius;offset+=2){
    let dot=0,energy=0
    for(let i=-width;i<=width;i+=3){
      const value=mono[predicted+offset+i]
      dot+=mono[anchor+i]*value
      energy+=value*value
    }
    const score=dot/Math.sqrt(energy+1e-9)
    if(score>best){
      best=score
      position=predicted+offset
    }
  }
  return position
}

// When the lead is polyphonic or a consonant has no reliable pitch, shift
// short overlapping grains instead of copying the lead into the harmony.
function shiftGap(mono,first,last,ratio){
  const step=512,span=step*2
  const sound=new Float32Array(last-first)
  const window=new Float32Array(span)
  for(let i=0;i<span;i++)window[i]=.5-.5*Math.cos(Math.PI*i/step)
  const sample=position=>{
    const i=Math.floor(position)
    return i<0||i+1>=mono.length?0:mono[i]+(mono[i+1]-mono[i])*(position-i)
  }
  let previous=first-step*ratio
  for(let center=first;center<last+step;center+=step){
    let anchor=center
    if(center!==first){
      let best=-Infinity
      // Align the overlapping waveforms, limiting drift from the source time.
      for(let offset=-256;offset<=256;offset+=4){
        let dot=0,energy=0,reference=0
        for(let i=0;i<step;i+=8){
          const x=sample(previous+i*ratio)
          const y=sample(center+offset+(i-step)*ratio)
          dot+=x*y
          energy+=y*y
          reference+=x*x
        }
        const score=2*dot/(energy+reference+1e-8)-Math.abs(offset)*.0002
        if(score>best){
          anchor=center+offset
          best=score
        }
      }
    }
    for(let i=0;i<span;i++){
      const index=center-step+i-first
      if(index>=0&&index<sound.length)sound[index]+=sample(anchor+(i-step)*ratio)*window[i]
    }
    previous=anchor
  }
  return sound
}

// Match each output pulse to the nearest input pulse, preserving phrase length.
function synthesize(mono,midi,shifts,backing,track){
  const output=new Float32Array(mono.length),weights=new Float32Array(mono.length)
  let center=0,anchor=0,ratio=0
  while(center<mono.length){
    const frame=Math.floor(center/hop)
    if(!shifts[frame]){
      center=(frame+1)*hop
      ratio=0
      continue
    }
    const fraction=center/hop-frame
    const next=Math.min(frame+1,midi.length-1)
    const note=shifts[next]&&Math.abs(midi[next]-midi[frame])<2?
      midi[frame]+fraction*(midi[next]-midi[frame]):midi[frame]
    const period=rate/(440*2**((note-69)/12))
    if(!ratio||Math.abs(anchor-center)>period*3)anchor=Math.round(center)
    const target=shifts[next]?shifts[frame]+fraction*(shifts[next]-shifts[frame]):shifts[frame]
    ratio=ratio?ratio+(target-ratio)*Math.min(1,period/(ratio*rate*.022)):target
    while(anchor<center-period/2)anchor=nextPulse(mono,anchor,period)
    const to=Math.round(center)
    // Preserve the original vowel resonances. For wide shifts, resample
    // partway to avoid cancelling the fundamental on an octave jump.
    const stretch=ratio<1?ratio:1+(ratio-1)*Math.min(1,Math.max(0,(ratio-1.25)/.65))
    const radius=Math.ceil(period/Math.min(stretch,ratio))
    for(let i=-radius;i<=radius;i++){
      const source=anchor+i*stretch
      const point=Math.floor(source)
      if(to+i<0||to+i>=mono.length||point<0||point+1>=mono.length)continue
      const w=.5+.5*Math.cos(Math.PI*i/radius)
      output[to+i]+=(mono[point]+(mono[point+1]-mono[point])*(source-point))*w
      weights[to+i]+=w
    }
    center+=period/ratio
  }
  // Match the energy of each vowel to the original. A higher harmony uses
  // fewer source cycles, so it can otherwise lose volume on sustained notes.
  const levels=new Float32Array(midi.length),reference=new Float32Array(midi.length)
  for(let i=0;i<output.length;i++){
    output[i]/=Math.max(.85,weights[i])
    levels[Math.floor(i/hop)]+=output[i]**2/hop
    reference[Math.floor(i/hop)]+=mono[i]**2/hop
  }
  const gains=new Float32Array(levels.length)
  for(let f=0;f<levels.length;f++){
    if(!shifts[f])continue
    let energy=0,original=0,count=0
    for(let j=Math.max(0,f-3);j<=Math.min(levels.length-1,f+3);j++){
      if(shifts[j]){
        energy+=levels[j]
        original+=reference[j]
        count++
      }
    }
    const gain=Math.sqrt((original+1e-8)/(energy+1e-8))
    const smooth=Math.sqrt(energy/count/(levels[f]+1e-9))
    gains[f]=Math.min(1.8,Math.max(.74,gain**.7*smooth**.4))
  }
  // Limit gain changes across individual pulses and avoid boosting a single noise spike.
  const smooth=gains.slice()
  for(let f=1;f<gains.length-1;f++){
    if(gains[f-1]&&gains[f]&&gains[f+1])smooth[f]=.1*gains[f-1]+.8*gains[f]+.1*gains[f+1]
  }
  for(let i=0;i<output.length;i++){
    const at=Math.max(0,i/hop-.5),frame=Math.floor(at)
    const next=smooth[frame]&&smooth[frame+1]||smooth[frame]
    output[i]*=smooth[frame]+(at-frame)*(next-smooth[frame])
  }
  const unpitched=consonants(mono,midi,shifts,backing)
  const fallback=track.mode==='fixed'?track.shift:shiftFor(69,track,0)
  const shifted=new Float32Array(mono.length)
  for(let f=0;f<unpitched.length;f++){
    if(!unpitched[f])continue
    const first=f
    while(f<unpitched.length&&unpitched[f])f++
    const start=Math.max(0,(first-1)*hop),end=Math.min(mono.length,(f+1)*hop)
    // A clip may start or end on an untracked syllable.
    const ratio=shifts[first-1]||shifts[f]||2**(fallback/12)
    shifted.set(shiftGap(mono,start,end,ratio),start)
  }
  // A weak syllable between two strong vowels needs extra support. Limit
  // the lift to the separated voice so backing instruments stay out of the mix.
  for(let f=0;f<unpitched.length;f++){
    if(!unpitched[f])continue
    let nearby=0
    for(let j=Math.max(0,f-12);j<=Math.min(shifts.length-1,f+12);j++){
      if(shifts[j])nearby=Math.max(nearby,reference[j])
    }
    const lift=Math.sqrt(nearby/(reference[f]+1e-8))
    unpitched[f]*=Math.max(1,Math.min(1.65,lift**.42))
  }
  for(let f=0;f<shifts.length;f++){
    if(!shifts[f])continue
    const first=f
    while(f<shifts.length&&shifts[f])f++
    const start=first*hop,end=Math.min(output.length,f*hop)
    const fade=Math.min(hop,Math.floor((end-start)/2))
    for(let i=0;i<fade;i++){
      const gain=.5-.5*Math.cos(Math.PI*i/fade)
      output[start+i]*=gain
      output[end-1-i]*=gain
      weights[start+i]=(1-gain)*(unpitched[first-1]||0)
      weights[end-1-i]=(1-gain)*(unpitched[f]||0)
    }
    weights.fill(0,start+fade,end-fade)
  }
  // Preserve the timing of sibilants by restoring only the high-frequency
  // difference between the separated vocal and the shifted consonant.
  let low=0,firstLow=0,secondLow=0
  for(let i=0;i<mono.length;i++){
    low+=.08*(shifted[i]-low)
    const difference=mono[i]-shifted[i]
    firstLow+=.46*(difference-firstLow)
    const high=difference-firstLow
    secondLow+=.46*(high-secondLow)
    const frame=Math.floor(i/hop)
    const consonant=.85*(shifted[i]+high-secondLow)-.3*low
    if(shifts[frame]){
      output[i]+=consonant*weights[i]
      continue
    }
    if(!unpitched[frame])continue
    const left=unpitched[frame-1]||unpitched[frame]
    const right=unpitched[frame+1]||unpitched[frame]
    const fraction=i/hop-frame-.5
    const strength=unpitched[frame]+Math.abs(fraction)*((fraction<0?left:right)-unpitched[frame])
    output[i]+=consonant*strength
  }
  // Match the local envelope after overlaps, including weak attacks.
  const correction=new Float32Array(midi.length)
  for(let f=0;f<correction.length;f++){
    let energy=0
    for(let i=f*hop;i<Math.min(mono.length,(f+1)*hop);i++)energy+=output[i]**2/hop
    const factor=Math.sqrt((reference[f]+1e-7)/(energy+1e-7))
    correction[f]=Math.min(1.8,Math.max(.55,factor**.85))
  }
  for(let i=0;i<output.length;i++){
    const at=Math.max(0,i/hop-.5),frame=Math.floor(at)
    const next=correction[frame+1]??correction[frame]
    output[i]*=correction[frame]+(next-correction[frame])*(at-frame)
  }
  return output
}

// A supported note should keep its consonants even when they are quieter than
// the instruments. Isolated low-energy pitch detections during rests should
// contribute much less to a harmony.
function harmonyGain(mono,backing,midi){
  const support=new Float32Array(midi.length)
  const gain=new Float32Array(midi.length)
  const detail=new Float32Array(midi.length)
  let low=0,mid=0
  for(let f=0;f<midi.length;f++){
    let vocal=0,music=0,upper=0
    for(let i=f*hop;i<Math.min(mono.length,(f+1)*hop);i++){
      vocal+=mono[i]**2
      music+=backing[i]**2
      low+=.24*(mono[i]-low)
      mid+=.24*(mono[i]-low-mid)
      upper+=(mono[i]-low-mid)**2
    }
    const relative=Math.sqrt(vocal/(music+1e-9))
    support[f]=Math.min(1,relative*(midi[f]?3:1.8))
    detail[f]=Math.sqrt(upper/(vocal+1e-9))
  }
  for(let f=0;f<gain.length;f++){
    let nearby=0,texture=0,weightSum=0
    for(let j=Math.max(0,f-7);j<=Math.min(gain.length-1,f+7);j++){
      nearby=Math.max(nearby,support[j]*(1-Math.abs(j-f)/10))
      const weight=8-Math.abs(j-f)
      texture+=detail[j]*weight
      weightSum+=weight
    }
    const evidence=.6*support[f]+.4*nearby
    // Narrow instrumental notes can pass a pitch detector. The upper
    // harmonics and consonants give a second cue for vocal presence.
    // Low voices have less energy above the formants. Don't interpret that
    // alone as leakage when a sustained lower note is present.
    const lowVoice=midi[f]?Math.min(1,Math.max(0,(56-midi[f])/12)):0
    const clarity=Math.min(1,texture/weightSum/.16+lowVoice)
    const presence=Math.min(1,evidence*2)
    const consonant=!midi[f]&&nearby>.5
    gain[f]=(.35+.65*presence)*(.38+.62*(consonant?1:clarity))
  }
  return gain
}

export function makeMix(channels,voice,config,progress){
  const length=voice[0].length
  const mono=new Float32Array(length)
  for(let i=0;i<length;i++)mono[i]=(voice[0][i]+voice[1][i])/2
  const {midi,rms}=pitch(mono,progress)
  const centers=noteCenters(midi)
  const tracks=[]
  const warnings=[]
  function add(name,samples,octave=[]){
    const pcm=new Int16Array(length*samples.length)
    for(let c=0;c<samples.length;c++)for(let i=0;i<length;i++){
      pcm[i*samples.length+c]=Math.round(Math.min(1,Math.max(-1,samples[c][i]))*32767)
    }
    const values=peaks(pcm,samples.length)
    for(let i=0;i<values.length;i++)values[i]/=32767
    tracks.push({name,pcm,peaks:values,channels:samples.length,octave})
  }
  add('Vocal',voice)
  let backing
  if(config.separate){
    const music=channels.map((v,c)=>v.map((x,i)=>x-voice[c][i]))
    add('Nhac-nen',music)
    backing=music[0].map((x,i)=>(x+music[1][i])*.5)
  }
  const uses_scale=config.tracks.some(t=>t.mode==='scale'&&t.id[0]!=='8'&&t.id!=='5-tren')
  const backingNotes=backing&&uses_scale&&config.key<0?accompaniment(backing):null
  const detected=estimate(centers,backingNotes)
  const key=config.key<0?detected.key:config.key
  const clarity=backing&&config.fast?harmonyGain(mono,backing,midi):null
  for(const track of config.tracks){
    progress('Tạo bè · '+track.id)
    const {shifts,octave}=targets(midi,centers,track,key,config,backingNotes)
    if(midi.some((note,i)=>note&&!shifts[i]))warnings.push('Một số nốt của '+track.id+' nằm ngoài âm vực đã chọn và được tắt.')
    const name=track.mode==='fixed'?track.id+'_'+(track.shift>0?'+':'')+track.shift+'st':track.id
    const harmony=synthesize(mono,midi,shifts,backing,track)
    if(clarity){
      for(let i=0;i<length;i++){
        const frame=Math.floor(i/hop),next=clarity[frame+1]??clarity[frame]
        harmony[i]*=clarity[frame]+(next-clarity[frame])*(i/hop-frame)
      }
    }
    // Leave headroom for the mix without flattening peaks into hard clips.
    let peak=0
    for(const sample of harmony)peak=Math.max(peak,Math.abs(sample))
    if(peak>.96){
      const gain=.96/peak
      for(let i=0;i<length;i++)harmony[i]*=gain
    }
    add(name,[harmony],octave)
  }
  if(uses_scale&&config.key<0&&detected.confidence<15)warnings.push('Chưa chắc giọng của bài. Bạn có thể chọn giọng thủ công.')
  return {key,manual:config.key>=0,confidence:detected.confidence,uses_scale,tracks,warnings,
    weak:regions(midi.map((v,i)=>!v&&rms[i]>.002),config.start),start:config.start,duration:length/rate}
}
