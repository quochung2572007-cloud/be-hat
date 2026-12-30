const $ = id => document.getElementById(id)
const hosted = document.body.dataset.hosted==='1'
const browserMode = document.body.dataset.browser==='1'
const scaleGuide=browserMode?'Quãng 3 tự chọn nốt theo giọng hát và nhạc đệm. Quãng 5 trên giữ +7 bán âm.':'Bè theo thang âm là gợi ý tự động. Quãng 3 và 5 có thể không hợp với một số hợp âm.'
const demo = document.body.dataset.demo==='1'
const maxBytes = (demo?16:512)*1024**2
const maxSeconds = demo?20:300
const retention = hosted?Math.ceil(+document.body.dataset.ttl/60)+' phút':'1 giờ'
if(hosted){
  document.querySelector('.live').textContent='Xử lý trên máy chủ'
  $('drop').querySelector('.hint').textContent='Tệp được gửi đến máy chủ để tạo bè'
}
if(demo){
  $('drop').querySelector('.hint').textContent='Bản dùng thử · Chọn đoạn hát không có nhạc đệm'
  document.querySelector('.formats span:last-child').textContent='Tối đa 20 giây · 16 MB âm thanh'
  $('separate').checked=false
  $('separate').closest('label').hidden=true
}
if(browserMode){
  $('drop').querySelector('.hint').textContent='Âm thanh được xử lý ngay trên thiết bị của bạn'
  $('exports').hidden=true
  $('guide').textContent=scaleGuide
  $('nextPart').textContent='Nghe thử 10 giây tiếp theo'
  $('warningKey').nextSibling.textContent=' đánh dấu đoạn khó nhận diện cao độ. Vùng tím đánh dấu nốt đổi octave.'
  const toggle=$('separate').closest('label')
  toggle.querySelector('small').textContent='Tắt nếu bản thu chỉ có giọng hát.'
  toggle.insertAdjacentHTML('afterend','<select id="separator" aria-label="Cách tách giọng"><option value="fast">Tách nhanh · Spleeter</option><option value="detailed">Tách chi tiết · MDX-Net</option></select>')
  $('separate').onchange=()=>{$('separator').hidden=!$('separate').checked}
}
const audio = $('player')
const originalAudio = $('originalAudio')
const keys = ['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B']
const tones = ['#85efc6','#bba1fa','#ffad94']
const note = n => keys[n%12]+(Math.floor(n/12)-1)
const keyName = n => keys[n%12]+(n<12?' trưởng':' thứ tự nhiên')
const label = id => 'Quãng '+id[0]+(id.endsWith('tren')?' trên':' dưới')
const option = (v,t) => '<option value="'+v+'">'+t+'</option>'
const numbers = (a,b,fn) => Array.from({length:b-a+1},(_,i)=>fn(i+a)).join('')
const clock = seconds => {
  const tenths=Math.round(seconds*10)
  return Math.floor(tenths/600)+':'+((tenths%600)/10).toFixed(1).padStart(4,'0')
}
const range = (a,b) => Math.round(a*100)/100+'–'+Math.round(b*100)/100+' s'
const icon = '<svg viewBox="0 0 24 24"><path d="M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>'
let project, source, result, activeJob, abort, retry, mode='scale', busy=false, edits=[], tracks=[], mix, mixURL
let pending, changingProject=false
let mixTimer, loop=false, renderId, preview=false
let context, liveNodes=[], anchor=0, cursor=0, clockTimer
function remember(){
  if(browserMode)return
  try{
    if(!project){sessionStorage.removeItem('behat');return}
    const saved={project,renderId:result?renderId:null,preview,activeJob:busy==='render'?activeJob:null,
      edits,mode,from:$('from').value,to:$('to').value,separate:$('separate').checked,key:$('key').value,
      shortRequest,loop,a:$('a').value,b:$('b').value,tempo:$('tempo').value,position:result?currentTime():0,
      voices:voices.map(row=>({selected:row.querySelector('input').checked,
        values:[...$('controls-'+row.dataset.id).querySelectorAll('select')].map(s=>s.value)})),
      mixer:tracks.map(({name,volume,pan,mute,solo})=>({name,volume,pan,mute,solo}))}
    sessionStorage.setItem('behat',JSON.stringify(saved))
  }catch{}
}
for(const field of ['key','localKey']){
  $(field).innerHTML=option(-1,field==='key'?'Tự động nhận diện':'Giữ giọng hiện tại')+numbers(0,23,n=>option(n,keyName(n)))
}
const pitches = numbers(0,127,n=>option(n,note(n)))
const semitones = numbers(-12,12,n=>option(n,(n>0?'+':'')+n+' bán âm'))
for(const [i,n] of [3,5,8].entries()){
  const group=document.createElement('div')
  group.className='slot'
  group.style.setProperty('--tone',tones[i])
  group.innerHTML='<h3>Quãng '+n+'</h3>'
  for(const dir of ['tren','duoi']){
    const id=n+'-'+dir
    const row=document.createElement('div')
    row.className='voice'
    row.dataset.id=id
    row.innerHTML='<label><input type="checkbox" '+(id==='3-tren'?'checked':'')+'>'+(dir==='tren'?'↑ Trên':'↓ Dưới')+'</label>'
    const controls=document.createElement('div')
    controls.id='controls-'+id
    controls.innerHTML='<h3>'+label(id)+'</h3>'+
      '<select hidden class="fixed" aria-label="Bán âm '+label(id)+'">'+semitones+'</select>'+
      '<small>Âm vực từ nốt thấp đến cao</small><div class="row limits"><select aria-label="Nốt thấp nhất '+label(id)+'">'+pitches+'</select><select aria-label="Nốt cao nhất '+label(id)+'">'+pitches+'</select></div>'
    controls.querySelector('.fixed').value=(dir==='tren'?1:-1)*[4,7,12][i]
    const [low,high]=controls.querySelectorAll('.limits select')
    low.value=0
    high.value=127
    $('advancedControls').append(controls)
    group.append(row)
  }
  $('choices').append(group)
}
const voices = [...document.querySelectorAll('.voice')]
let shortRequest=false
function update(){
  let count=0
  for(const row of voices){
    const selected=row.querySelector('input').checked
    if(selected) count++
    const controls=$('controls-'+row.dataset.id)
    controls.hidden=!selected
    controls.querySelector('.fixed').hidden=mode!=='fixed'
  }
  $('advancedTitle').textContent=mode==='scale'?'Chỉnh nâng cao':'Chỉnh nâng cao · Dịch quãng cố định'
  $('count').textContent=count+' bè đã chọn'
  $('preview').disabled=$('render').disabled=busy||changingProject||!source||!count
  $('fullMix').disabled=$('render').disabled
  if(browserMode){
    $('separator').hidden=!$('separate').checked
    $('separator').disabled=Boolean(busy)
  }
  if(browserMode&&preview)$('fullMix').hidden=Boolean(busy)
  $('nextPart').disabled=Boolean(busy)||changingProject
  $('remove').hidden=!project
  $('file').disabled=$('replaceFile').disabled=$('remove').disabled=changingProject||busy==='upload'
  $('summary').textContent=source&&!count?'Chọn ít nhất một bè để bắt đầu.':
    (source?'':'Chọn tệp để bắt đầu. ')+(browserMode?'Dự án sẽ đóng khi bạn tải lại trang.':'Dữ liệu tự xóa sau '+retention+' không hoạt động.')
}
$('choices').onchange=update
for(const id of ['scale','fixed']) $(id).onclick=()=>{
  mode=id
  $('scale').classList.toggle('on',mode==='scale')
  $('fixed').classList.toggle('on',mode==='fixed')
  $('guide').textContent=mode==='scale'?scaleGuide:'Mỗi bè dịch đúng số bán âm đã chọn. Âm vực có thể khiến nốt đổi octave.'
  update()
}
function canvas(el){
  const w=el.clientWidth,h=el.clientHeight
  el.width=w*devicePixelRatio
  el.height=h*devicePixelRatio
  const ctx=el.getContext('2d')
  ctx.scale(devicePixelRatio,devicePixelRatio)
  return {ctx,w,h}
}
function artwork(){
  const {ctx,w,h}=canvas($('art'))
  for(let x=0;x<w;x+=4){
    const side=Math.abs(x/w-.5)*2
    const height=(.2+.8*Math.sin(side*3.35)**2)*(.38+.3*Math.sin(x*.028)+.2*Math.sin(x*.16)+.1*Math.cos(x*.49))
    const size=height*h*.49*Math.max(0,Math.min(1,(side-(w<560 ? .72 : .24))*3))
    ctx.strokeStyle=x<w/2?'#74edc295':'#b692ff95'
    ctx.beginPath()
    ctx.moveTo(x,h/2-size)
    ctx.lineTo(x,h/2+size)
    ctx.stroke()
  }
}
function wave(el,values,color,start,duration,regions=[]){
  const {ctx,w,h}=canvas(el)
  const x=t=>(t-start)*w/duration
  const selected=el===$('sourceWave')?['from','to']:['a','b']
  const a=x(+$(selected[0]).value),b=x(+$(selected[1]).value)
  ctx.fillStyle='#ffffff10'
  ctx.fillRect(a,0,b-a,h)
  for(const [spans,fill] of regions){
    ctx.fillStyle=fill
    for(const [u,v] of spans)ctx.fillRect(x(u),0,Math.max(1,x(v)-x(u)),h)
  }
  for(let i=0;i<w;i+=2){
    let peak=0
    for(let j=Math.floor(i*values.length/w);j<Math.ceil((i+2)*values.length/w);j++) peak=Math.max(peak,values[j]||0)
    const size=Math.max(.6,peak*h*.46)
    ctx.fillStyle=color
    ctx.globalAlpha=(i<a||i>b) ? .35 : 1
    ctx.fillRect(i,h/2-size,1.4,2*size)
  }
  ctx.globalAlpha=1
}
function redraw(){
  if(source) wave($('sourceWave'),source.peaks,tones[0],0,source.duration)
  if(result) for(const track of tracks) wave(track.wave,track.peaks,track.color,result.start,result.duration,
    [[result.weak,'#ff966540'],[track.octave,'#ae8aff65']])
}
window.onresize=()=>{artwork();redraw()}
function selectRegion(el,start,duration,first,last){
  let origin
  function time(e){
    const box=el.getBoundingClientRect()
    return start+duration*Math.min(1,Math.max(0,(e.clientX-box.left)/box.width))
  }
  el.onpointerdown=e=>{
    el.setPointerCapture(e.pointerId)
    origin=time(e)
    if(first==='a')seekTo(origin-start)
    else if(!originalAudio.paused)originalAudio.currentTime=origin
  }
  el.onpointermove=e=>{
    if(origin==null || Math.abs(time(e)-origin)<.05)return
    $(first).value=Math.min(origin,time(e)).toFixed(2)
    $(last).value=Math.max(origin,time(e)).toFixed(2)
    if(first==='a')$('loopRange').hidden=false
    redraw()
  }
  el.onpointerup=el.onpointercancel=()=>{
    origin=null
    if(first==='a')syncPlaybackLoop()
  }
}
for(const id of ['a','b','from','to'])$(id).oninput=()=>{
  if(id==='a'||id==='b')syncPlaybackLoop()
  redraw()
}
function show(text,error=false){
  if(error&&busy&&result){
    $('notice').textContent=text
    $('notice').hidden=false
    return
  }
  $('progress').hidden=false
  $('progress').classList.toggle('error',error)
  $('message').textContent=text
  $('retry').hidden=!error||!retry
  $('dismiss').hidden=!error
  $('stop').hidden=error
}
$('dismiss').onclick=()=>{$('progress').hidden=true}
$('retry').onclick=()=>retry()
async function request(url,options={}){
  let res
  try{
    if(options.method)options.headers={...options.headers,'X-BeHat':'1'}
    res=await fetch(url,options)
  }catch(error){
    if(error.name==='AbortError')throw error
    throw new Error(hosted?'Mất kết nối với máy chủ. Hãy thử lại.':'Mất kết nối với Bè Hát. Mở start.cmd rồi bấm Thử lại.')
  }
  if(!res.ok){
    const data=await res.json().catch(()=>({}))
    throw new Error(typeof data.detail==='string'?data.detail:'Kiểm tra lại dữ liệu hoặc kết nối đến ứng dụng.')
  }
  return res
}
function run(action,finish,kind='render',existing=null){
  if(busy||changingProject)return
  retry=()=>run(action,finish,kind,existing)
  busy=kind
  update()
  abort=new AbortController()
  pending=processJob(action,finish,abort.signal,existing)
}
async function processJob(action,finish,signal,existing){
  show(browserMode?'Đang xử lý trên thiết bị…':'Đang gửi dữ liệu…')
  try{
    if(browserMode){
      const data=await action(signal)
      if(!signal.aborted){
        await finish(data,'browser',signal)
        $('progress').hidden=true
      }
      return
    }
    if(existing)activeJob=existing
    else{
      const reply=await action(busy==='upload'?signal:undefined)
      activeJob=(await reply.json()).id
    }
    remember()
    let firstMix=Boolean(existing&&result)
    while(!signal.aborted){
      const state=await (await request('/job/'+activeJob,{signal})).json()
      if(signal.aborted)break
      if(state.state==='error'||state.state==='cancelled') throw new Error(state.message)
      if(state.state==='done'){
        await finish(state.result,activeJob,signal)
        $('progress').hidden=true
        break
      }
      if(state.preview&&!firstMix){
        firstMix=true
        const partial=await (await request('/job/'+state.preview,{signal})).json()
        if(partial.result)await loadMix(partial.result,state.preview,signal,true)
      }
      show(state.message)
      await new Promise(resolve=>setTimeout(resolve,hosted?1200:350))
    }
  }catch(error){
    if(!signal.aborted){
      busy=false
      if(activeJob&&error.message.startsWith('Mất kết nối')){
        const id=activeJob
        retry=()=>run(null,finish,kind,id)
      }
      show(error.message,true)
    }
  }finally{
    if(!signal.aborted){activeJob=null;remember()}
    busy=false
    update()
  }
}
async function stopTask(){
  if(!busy)return
  abort.abort()
  await pending
  const id=activeJob
  activeJob=null
  remember()
  if(id)await request('/cancel/'+id,{method:'POST'})
}
$('stop').onclick=async()=>{
  if(changingProject)return
  changingProject=true
  update()
  try{
    await stopTask()
    show('Đã hủy tác vụ.',true)
  }catch(e){show(e.message,true)}
  finally{changingProject=false;update()}
}
function clearResult(){
  clearTimeout(mixTimer)
  pausePlayback()
  originalAudio.pause()
  cursor=0
  audio.removeAttribute('src')
  audio.load()
  URL.revokeObjectURL(mixURL)
  mix=null
  tracks=[]
  result=null
  loop=false
  syncLoop()
  $('notice').hidden=true
  $('result').hidden=true
  $('tracks').replaceChildren()
}
async function remove(){
  if(changingProject||!project)return
  if(!confirm((busy?'Dừng tác vụ đang chạy và xóa':'Xóa')+' dự án cùng các bản bè đã tạo?'))return
  changingProject=true
  update()
  show('Đang xóa dự án…')
  $('stop').hidden=true
  try{
    if(busy){
      abort.abort()
      await pending
      activeJob=null
    }
    await deleteSource()
  }finally{
    changingProject=false
    update()
  }
  clearResult()
  source=project=null
  remember()
  edits=[]
  retry=null
  $('key').value=-1
  $('source').hidden=true
  $('upload').hidden=false
  $('progress').hidden=true
  update()
  artwork()
}
async function deleteSource(){
  originalAudio.pause()
  originalAudio.removeAttribute('src')
  originalAudio.load()
  if(browserMode)URL.revokeObjectURL(source.url)
  else await request('/project/'+project,{method:'DELETE'})
}
$('remove').onclick=()=>remove().catch(e=>show(e.message,true))
$('whole').onclick=()=>{
  $('from').value=0
  $('to').value=source.duration
  redraw()
}
async function extractAudio(file,signal){
  show('Đọc âm thanh từ video…')
  const media=await import('./mediabunny.mjs')
  const input=new media.Input({source:new media.BlobSource(file),formats:[media.MP4,media.QTFF,media.WEBM,media.MATROSKA]})
  try{
    const [track]=await input.getAudioTracks()
    if(!track)throw new Error('Video không có âm thanh.')
    const codec=await track.getCodec()
    const format=codec==='aac'?new media.Mp4OutputFormat():new media.MkvOutputFormat()
    if(!format.getSupportedCodecs().includes(codec))return file
    const duration=await track.getDurationFromMetadata()
    if(duration>maxSeconds+.02)throw new Error('Âm thanh dài hơn '+(demo?'20 giây':'5 phút')+'. Hãy cắt đoạn ngắn hơn.')
    const target=new media.BufferTarget()
    const output=new media.Output({format,target})
    const source=new media.EncodedAudioPacketSource(codec)
    output.addAudioTrack(source)
    await output.start()
    const decoderConfig=await track.getDecoderConfig()
    let bytes=0,last=0
    for await(const packet of new media.EncodedPacketSink(track).packets()){
      signal.throwIfAborted()
      bytes+=packet.byteLength
      if(bytes>maxBytes||packet.timestamp>maxSeconds+.02)return file
      if(packet.timestamp-last>=1){
        last=packet.timestamp
        show('Đọc âm thanh · '+clock(last)+(duration?' / '+clock(duration):''))
      }
      await source.add(packet,{decoderConfig})
    }
    await output.finalize()
    return new Blob([target.buffer])
  }finally{input.dispose()}
}
async function sendSource(file,video,signal){
  let body=file
  if(video){
    try{body=await extractAudio(file,signal)}
    catch(error){
      if(signal.aborted||error.message.startsWith('Âm thanh dài')||error.message==='Video không có âm thanh.')throw error
    }
  }
  signal.throwIfAborted()
  if(browserMode){
    show('Đọc âm thanh trên thiết bị…')
    const decoder=new OfflineAudioContext(2,1,44100)
    let buffer
    try{buffer=await decoder.decodeAudioData(await body.arrayBuffer())}
    catch{throw new Error('Trình duyệt không đọc được âm thanh. Hãy thử WAV, MP3 hoặc MP4 có âm thanh AAC.')}
    signal.throwIfAborted()
    if(buffer.duration<.5||buffer.duration>300.02)throw new Error('Chọn bản thu từ 0,5 giây đến 5 phút.')
    const peaks=new Float32Array(Math.ceil(buffer.length/882))
    for(let c=0;c<buffer.numberOfChannels;c++){
      const samples=buffer.getChannelData(c)
      for(let i=0;i<samples.length;i++){
        const index=Math.floor(i/882)
        peaks[index]=Math.max(peaks[index],Math.abs(samples[i]))
      }
    }
    return {name:file.name,duration:buffer.duration,buffer,url:URL.createObjectURL(body),peaks}
  }
  if(hosted&&body.size>maxBytes)throw new Error('Hãy chọn tệp âm thanh dưới '+(demo?16:512)+' MB.')
  const url='/source?name='+encodeURIComponent(file.name)+'&video='+video
  const label=video&&body===file?'Đọc video':'Nạp âm thanh'
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest()
    xhr.open('POST',url)
    xhr.setRequestHeader('Content-Type','application/octet-stream')
    xhr.setRequestHeader('X-BeHat','1')
    const cancel=()=>xhr.abort()
    signal.addEventListener('abort',cancel,{once:true})
    xhr.onloadend=()=>signal.removeEventListener('abort',cancel)
    xhr.upload.onprogress=e=>{
      if(e.lengthComputable)show(label+' · '+Math.round(e.loaded/e.total*100)+'%')
    }
    xhr.onload=()=>{
      if(xhr.status===200)resolve(new Response(xhr.responseText))
      else{
        let message='Không thể nạp tệp. Hãy thử lại.'
        try{message=JSON.parse(xhr.responseText).detail||message}catch{}
        reject(new Error(message))
      }
    }
    xhr.onerror=()=>reject(new Error(hosted?'Mất kết nối với máy chủ. Hãy thử lại.':'Mất kết nối với Bè Hát. Mở start.cmd rồi thử lại.'))
    xhr.onabort=()=>reject(new DOMException('Đã hủy','AbortError'))
    xhr.send(body)
  })
}
async function upload(file){
  if(!file||changingProject||busy==='upload')return
  const video=/\.(mp4|mov|webm)$/i.test(file.name)||file.type.startsWith('video/')
  const error=file.size>(video?2048*1024**2:maxBytes)?(demo?'Tệp vượt giới hạn 2 GB cho video hoặc 16 MB cho âm thanh.':'Tệp vượt giới hạn 2 GB cho video hoặc 512 MB cho âm thanh.'):
    !/\.(wav|mp3|m4a|flac|ogg|mp4|mov|webm)$/i.test(file.name)&&!/^((audio|video)\/)/.test(file.type)?'Chọn tệp âm thanh hoặc video thuộc định dạng được hỗ trợ.':''
  if(error){
    if(busy)alert(error)
    else{retry=null;show(error,true)}
    return
  }
  if(busy){
    if(!confirm('Dừng tạo bè cho bản hiện tại để đổi sang tệp mới?'))return
    changingProject=true
    update()
    try{await stopTask()}
    catch(e){show(e.message,true);return}
    finally{changingProject=false;update()}
  }
  run(signal=>sendSource(file,video,signal),async(data,id)=>{
    if(project)await deleteSource()
    clearResult()
    edits=[]
    $('key').value='-1'
    $('separate').checked=!demo
    openSource(data,id)
  },'upload')
}
function openSource(data,id){
  source=data
  project=id
  originalAudio.src=browserMode?data.url:'/original/'+id
  $('upload').hidden=true
  $('source').hidden=false
  $('sourceName').textContent=data.name+' · '+clock(data.duration)
  $('sourceName').title=data.name
  $('whole').click()
  selectRegion($('sourceWave'),0,data.duration,'from','to')
  update()
}
$('original').onclick=()=>{
  if(!originalAudio.paused)return originalAudio.pause()
  pausePlayback()
  if(!originalAudio.src)originalAudio.src='/original/'+project
  originalAudio.currentTime=+$('from').value
  originalAudio.play().catch(()=>show('Không phát được bản gốc. Hãy thử lại.',true))
}
originalAudio.onplaying=()=>$('original').textContent='Dừng nghe'
originalAudio.onpause=()=>$('original').textContent='Nghe gốc'
originalAudio.ontimeupdate=()=>{
  if(!originalAudio.paused && originalAudio.currentTime>=+$('to').value)originalAudio.pause()
}
$('replaceFile').accept=$('file').accept
$('file').onchange=$('replaceFile').onchange=e=>{
  const file=e.target.files[0]
  e.target.value=''
  if(file)upload(file)
}
document.ondragover=e=>{e.preventDefault();$('drop').classList.add('hot')}
document.ondragleave=()=>$('drop').classList.remove('hot')
document.ondrop=e=>{e.preventDefault();$('drop').classList.remove('hot');upload(e.dataTransfer.files[0])}
document.onpaste=e=>{if(e.clipboardData.files.length)upload(e.clipboardData.files[0])}
function render(short,previewStart){
  if(busy||changingProject)return
  const start=previewStart??+$('from').value,end=Math.min(source.duration,+$('to').value)
  retry=null
  if(start<0||end-start<.49||+$('to').value>source.duration+.005)return show('Chọn đoạn dài ít nhất 0,5 giây trong bản thu.',true)
  shortRequest=short
  const config={start,end:short?Math.min(end,start+10):end,separate:!demo&&$('separate').checked,key:+$('key').value,edits,
    tracks:voices.filter(v=>v.querySelector('input').checked).map(v=>{
      const [shift,low,high]=$('controls-'+v.dataset.id).querySelectorAll('select')
      return {id:v.dataset.id,mode,shift:+shift.value,low:+low.value,high:+high.value}
    })}
  pausePlayback()
  originalAudio.pause()
  run(signal=>browserMode?renderInBrowser(config,signal):request('/render/'+project,{method:'POST',body:JSON.stringify(config),headers:{'Content-Type':'application/json'},signal}),
    (data,id,signal)=>loadMix(data,id,signal,short))
}
function renderInBrowser(config,signal){
  config.fast=$('separator').value==='fast'
  const start=Math.round(config.start*44100),end=Math.round(config.end*44100)
  const channels=[0,1].map(i=>source.buffer.getChannelData(i%source.buffer.numberOfChannels).slice(start,end))
  const stem=source.stem
  const offset=stem?start-stem.start:0
  const cached=config.separate&&stem?.fast===config.fast&&offset>=0&&offset+channels[0].length<=stem.pcm.length/2?
    stem.pcm.subarray(2*offset,2*(offset+channels[0].length)):null
  return new Promise((resolve,reject)=>{
    const worker=new Worker('./browser-worker.mjs?v=10',{type:'module'})
    const close=()=>worker.terminate()
    signal.addEventListener('abort',()=>{close();reject(signal.reason)},{once:true})
    worker.onerror=()=>{close();reject(new Error('Không thể khởi động bộ xử lý âm thanh. Hãy tải lại trang.'))}
    worker.onmessage=async({data})=>{
      if(data.message)return show(data.message)
      if(data.preview){
        try{await loadMix(data.preview,'browser',signal,true)}
        catch(error){close();reject(error)}
        return
      }
      close()
      if(data.error)reject(new Error(data.error))
      else if(data.result?.tracks&&Number.isFinite(data.result.duration))resolve(data.result)
      else reject(new Error('Bộ xử lý chưa trả về bản phối. Hãy bấm Thử lại.'))
    }
    worker.postMessage({channels,config,cached},channels.map(c=>c.buffer))
  })
}
async function readTrack(id,index,signal,frames){
  if(hosted && audio.canPlayType('audio/ogg; codecs="opus"')){
    try{
      const bytes=await (await request('/listen/'+id+'/'+index,{signal})).arrayBuffer()
      const decoder=new OfflineAudioContext(2,1,44100)
      const buffer=await decoder.decodeAudioData(bytes)
      const channels=buffer.numberOfChannels
      if(Math.abs(buffer.length-frames)>3)throw new Error('Sai thời lượng')
      const pcm=new Int16Array(channels*frames)
      for(let c=0;c<channels;c++){
        const values=buffer.getChannelData(c)
        for(let i=0;i<Math.min(frames,values.length);i++)
          pcm[i*channels+c]=Math.round(Math.max(-1,Math.min(1,values[i]))*32767)
      }
      return {channels,pcm}
    }catch(error){if(signal?.aborted)throw error}
  }
  const bytes=await (await request('/stem/'+id+'/'+index,{signal})).arrayBuffer()
  return {channels:new DataView(bytes).getUint16(22,true),pcm:new Int16Array(bytes,44)}
}
async function loadMix(data,id,signal,short,settings=tracks){
  const next=[]
  const frames=Math.round(data.duration*44100)
  const load=async(item,i)=>{
    const url='/stem/'+id+'/'+i
    const {channels,pcm}=browserMode?item:await readTrack(id,i,signal,frames)
    if(pcm.length!==frames*channels)throw new Error('Tệp âm thanh tải chưa đủ. Hãy thử lại.')
    const old=settings.find(t=>t.name===item.name)
    return {...item,url,pcm,channels,volume:old?.volume??(item.name==='Nhac-nen'?30:channels===1?65:90),
      pan:old?.pan??0,mute:old?.mute??false,solo:old?.solo??false}
  }
  for(let i=0;i<data.tracks.length;i+=2){
    if(!browserMode)show('Nạp track '+(i+1)+'/'+data.tracks.length)
    next.push(...await Promise.all(data.tracks.slice(i,i+2).map((item,j)=>load(item,i+j))))
  }
  if(signal?.aborted)return
  if(browserMode&&next.some(t=>t.name==='Nhac-nen')){
    const start=Math.round(data.start*44100)
    const stem=source.stem
    if(!stem||stem.fast!==data.fast||start<stem.start||start+frames>stem.start+stem.pcm.length/2){
      source.stem={start,fast:data.fast,pcm:next[0].pcm}
    }
  }
  const wasPlaying=liveNodes.length>0||!audio.paused
  const position=result&&result.start===data.start?currentTime():0
  const previousLoop=loop&&result?.start===data.start?[$('a').value,$('b').value]:null
  clearResult()
  result=data
  renderId=id
  preview=short
  tracks=next
  display()
  if(previousLoop)restoreLoop(...previousLoop)
  if(position<data.duration)seekTo(position)
  if(wasPlaying)$('play').click()
}
$('preview').onclick=()=>render(true)
$('render').onclick=()=>render(false)
function display(){
  $('result').hidden=false
  $('title').textContent=preview?'Bản nghe thử':'Bản phối'
  $('fullMix').hidden=!preview||(browserMode&&Boolean(busy))
  $('fullMix').disabled=Boolean(busy)
  const hasHarmony=tracks.some(t=>t.channels===1&&t.peaks.some(p=>p>.0001))
  $('practice').disabled=!hasHarmony
  $('nextPart').hidden=!preview||result.start+result.duration>=+$('to').value-.49
  const fixed=tracks.some(t=>t.name.includes('_'))
  const fifth=tracks.some(t=>t.name==='5-tren')
  const pitchLabel=fixed?'Dịch quãng cố định':result.uses_scale===false?(fifth?'Quãng 5 trên · +7 bán âm':'Bè cùng giọng, khác octave'):
    keyName(result.key)+(result.manual?' · Đã chọn':browserMode?' · Ước tính':' · Độ tin cậy '+result.confidence+'%')
  $('analysis').textContent=(hasHarmony?pitchLabel:'Chưa có bè nghe được')+' · '+range(result.start,result.start+result.duration)
  $('warnings').textContent=result.warnings.join(' ')+(hasHarmony?'':' Chọn đoạn có giọng hát hoặc tắt Tách giọng nếu bạn đã có bản thu riêng.')
  $('a').value=result.start
  $('b').value=(result.start+result.duration).toFixed(2)
  $('target').innerHTML=option('all','Tất cả bè')
  $('seek').max=result.duration
  for(const t of tracks){
    const harmony=t.channels===1
    const id=t.name.split('_')[0]
    const name=harmony?label(id)+(t.name.includes('_')?' '+t.name.split('_')[1].replace('st',' bán âm'):''):t.name==='Vocal'?'Giọng chính':'Nhạc nền'
    if(harmony)$('target').add(new Option(name,id))
    t.color=harmony?tones[[3,5,8].indexOf(+id[0])]:t.name==='Vocal'?'#83bbff':'#cbcdd6'
    const line=document.createElement('div')
    line.className='track'
    line.style.setProperty('--tone',t.color)
    line.innerHTML='<div><h3>'+name+'</h3><div class="row"><button>Tắt</button><button>Solo</button></div></div>'+
      '<div class="waveArea"><canvas class="wave"></canvas><i class="cursor" aria-hidden="true"></i></div><div class="controls"><label>Âm<input type="range" min="0" max="120" value="'+t.volume+'"><span></span></label>'+
      '<label>Pan<input type="range" min="-100" max="100" value="'+t.pan+'"><span></span></label></div>'+
      (browserMode?'':'<a class="btn" title="Tải WAV" href="'+t.url+'">'+icon+'</a>')
    $('tracks').append(line)
    t.wave=line.querySelector('canvas')
    t.marker=line.querySelector('.cursor')
    selectRegion(t.wave,result.start,result.duration,'a','b')
    if(t.octave.length){
      const info=document.createElement('small')
      info.textContent='Đổi octave · '+t.octave.map(s=>range(...s)).join(', ')
      line.firstElementChild.append(info)
    }
    for(const [i,button] of [...line.querySelectorAll('button')].entries()){
      const field=i?'solo':'mute'
      button.classList.toggle('on',t[field])
      button.setAttribute('aria-pressed',String(t[field]))
      button.setAttribute('aria-label',(i?'Solo ':'Tắt ')+name)
      button.onclick=()=>{
        t[field]=!t[field]
        if(t[field]){
          const other=line.querySelectorAll('button')[1-i]
          t[i?'mute':'solo']=false
          other.classList.remove('on')
          other.setAttribute('aria-pressed','false')
        }
        button.classList.toggle('on',t[field])
        button.setAttribute('aria-pressed',String(t[field]))
        schedule()
      }
    }
    for(const [i,input] of [...line.querySelectorAll('input')].entries()){
      const field=i?'pan':'volume'
      input.setAttribute('aria-label',(i?'Pan ':'Âm lượng ')+name)
      const reflect=()=>{input.nextSibling.textContent=i?(t.pan===0?'C':(t.pan<0?'L':'R')+Math.abs(t.pan)):t.volume+'%'}
      reflect()
      input.oninput=()=>{t[field]=+input.value;reflect();schedule()}
    }
  }
  editList()
  updateListenMode()
  if(+$('tempo').value!==1)remix()
  updateTime()
  redraw()
  $('result').scrollIntoView({behavior:'smooth'})
}
function schedule(){
  $('notice').hidden=true
  remember()
  updateListenMode()
  if(+$('tempo').value===1){
    setGains()
    return
  }
  clearTimeout(mixTimer)
  mixTimer=setTimeout(remix,100)
}
function levels(t,solo){
  const gain=t.mute||(solo&&!t.solo)?0:t.volume/100
  return [gain*Math.min(1,1-t.pan/100),gain*Math.min(1,1+t.pan/100)]
}
function setGains(){
  const solo=tracks.some(t=>t.solo)
  for(const {track,gains} of liveNodes){
    const amounts=levels(track,solo)
    gains.forEach((gain,i)=>gain.gain.setTargetAtTime(amounts[i],context.currentTime,.008))
  }
}
function loopBounds(){
  if(!loop||!result)return null
  const a=+$('a').value-result.start,b=Math.min(result.duration,+$('b').value-result.start)
  if(a>=0&&b>a+.1&&+$('b').value<=result.start+result.duration+.005)return [a,b]
  return null
}
function setNodeLoop(node,bounds){
  node.loop=Boolean(bounds)
  if(bounds){
    node.loopStart=bounds[0]
    node.loopEnd=bounds[1]
  }
}
function syncPlaybackLoop(){
  if(!liveNodes.length)return
  const position=currentTime()
  const bounds=loopBounds()
  for(const {node} of liveNodes)setNodeLoop(node,bounds)
  anchor=context.currentTime-position
  if(bounds&&(position<bounds[0]||position>=bounds[1]))seekTo(bounds[0])
}
function currentTime(){
  if(liveNodes.length){
    const elapsed=Math.max(0,context.currentTime-anchor)
    const node=liveNodes[0].node
    if(node.loop&&elapsed>=node.loopEnd){
      return node.loopStart+(elapsed-node.loopStart)%(node.loopEnd-node.loopStart)
    }
    return Math.min(result.duration,elapsed)
  }
  return +$('tempo').value===1?cursor:audio.currentTime
}
function pausePlayback(){
  if(liveNodes.length){
    cursor=currentTime()
    clearInterval(clockTimer)
    for(const {node} of liveNodes){node.stop();node.disconnect()}
    liveNodes=[]
    $('play').textContent='▶'
    $('play').ariaLabel='Phát'
  }
  audio.pause()
}
function livePlay(){
  if(!context){
    context=new AudioContext()
    const limiter=context.createDynamicsCompressor()
    limiter.threshold.value=-3
    limiter.knee.value=2
    limiter.ratio.value=20
    limiter.attack.value=.003
    limiter.release.value=.08
    limiter.connect(context.destination)
    context.mixBus=limiter
  }
  context.resume().catch(()=>show('Trình duyệt chưa thể phát âm thanh.',true))
  if(cursor>=result.duration)cursor=0
  for(const track of tracks){
    if(!track.buffer){
      const length=track.pcm.length/track.channels
      track.buffer=context.createBuffer(track.channels,length,44100)
      for(let c=0;c<track.channels;c++){
        const samples=track.buffer.getChannelData(c)
        for(let i=0;i<length;i++)samples[i]=track.pcm[i*track.channels+c]/32768
      }
    }
    const node=context.createBufferSource()
    node.buffer=track.buffer
    const split=context.createChannelSplitter(track.channels)
    const merge=context.createChannelMerger(2)
    node.connect(split)
    const gains=[0,1].map(c=>{
      const gain=context.createGain()
      gain.gain.value=0
      split.connect(gain,c%track.channels)
      gain.connect(merge,0,c)
      return gain
    })
    merge.connect(context.mixBus)
    liveNodes.push({track,node,gains})
  }
  setGains()
  const start=context.currentTime+.02
  anchor=start-cursor
  const bounds=loopBounds()
  for(const {node} of liveNodes){
    setNodeLoop(node,bounds)
    node.start(start,cursor)
  }
  $('play').textContent='Ⅱ'
  $('play').ariaLabel='Tạm dừng'
  clockTimer=setInterval(()=>{
    if(currentTime()>=result.duration&&!liveNodes[0]?.node.loop)pausePlayback()
    updateTime()
  },80)
}
function seekTo(seconds){
  if(+$('tempo').value===1){
    const bounds=loopBounds()
    if(bounds&&(seconds<bounds[0]||seconds>=bounds[1]))seconds=bounds[0]
    const playing=liveNodes.length>0
    pausePlayback()
    cursor=seconds
    if(playing)livePlay()
    updateTime()
  }else audio.currentTime=seconds
}
function remix(){
  clearTimeout(mixTimer)
  const solo=tracks.some(t=>t.solo)
  const count=tracks[0].pcm.length
  const samples=new Float32Array(count)
  for(const t of tracks){
    const [l,r]=levels(t,solo)
    if(!l&&!r)continue
    for(let i=0;i<count;i+=2){
      const j=t.channels===1?i/2:i
      samples[i]+=t.pcm[j]*l
      samples[i+1]+=t.pcm[j+t.channels-1]*r
    }
  }
  let peak=1
  for(const value of samples)peak=Math.max(peak,Math.abs(value)/29000)
  const bytes=new ArrayBuffer(44+count*2)
  const header=new DataView(bytes)
  for(const [at,value] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]){
    for(let i=0;i<value.length;i++)header.setUint8(at+i,value.charCodeAt(i))
  }
  for(const [at,value] of [[4,bytes.byteLength-8],[16,16],[24,44100],[28,176400],[40,count*2]]) header.setUint32(at,value,true)
  for(const [at,value] of [[20,1],[22,2],[32,4],[34,16]])header.setUint16(at,value,true)
  const pcm=new Int16Array(bytes,44)
  for(let i=0;i<count;i++)pcm[i]=Math.round(samples[i]/peak)
  mix=new Blob([bytes],{type:'audio/wav'})
  if(+$('tempo').value===1)return
  const resume=!audio.paused,position=audio.currentTime
  URL.revokeObjectURL(mixURL)
  mixURL=URL.createObjectURL(mix)
  audio.src=mixURL
  audio.playbackRate=+$('tempo').value
  audio.preservesPitch=true
  audio.currentTime=position
  if(resume)audio.play().catch(()=>{})
}
$('tempo').onchange=()=>{
  if(!result)return
  const playing=liveNodes.length||!audio.paused
  const position=liveNodes.length?currentTime():audio.src?audio.currentTime:cursor
  pausePlayback()
  cursor=position
  if(+$('tempo').value!==1){remix();audio.currentTime=position}
  else{audio.removeAttribute('src');audio.load()}
  if(playing)$('play').click()
}
$('play').onclick=()=>{
  originalAudio.pause()
  if(+$('tempo').value===1){
    if(liveNodes.length)pausePlayback()
    else{checkLoop();livePlay()}
    return
  }
  if(audio.paused){
    if(loop)checkLoop()
    audio.play().catch(()=>show('Trình duyệt không phát được âm thanh.',true))
  }else audio.pause()
}
audio.onplay=()=>{$('play').textContent='Ⅱ';$('play').ariaLabel='Tạm dừng'}
audio.onpause=()=>{$('play').textContent='▶';$('play').ariaLabel='Phát'}
$('seek').oninput=()=>seekTo(+$('seek').value)
function checkLoop(){
  const bounds=loopBounds()
  if(!bounds)return
  const [a,b]=bounds
  if(currentTime()>=b||currentTime()<a)seekTo(a)
}
function restoreLoop(a,b){
  if(+a<result.start||+b>result.start+result.duration+.005||+b-+a<.1)return
  $('a').value=a
  $('b').value=b
  loop=true
  syncLoop()
  redraw()
}
function syncLoop(){
  syncPlaybackLoop()
  $('loop').classList.toggle('primary',loop)
  $('loop').setAttribute('aria-pressed',String(loop))
  $('loopRange').hidden=!loop&&!$('editing').open
}
$('editing').ontoggle=syncLoop
$('loop').onclick=()=>{
  loop=!loop
  syncLoop()
  checkLoop()
}
$('repeatTen').onclick=()=>{
  const start=Math.min(currentTime(),Math.max(0,result.duration-10))
  $('a').value=(result.start+start).toFixed(2)
  $('b').value=(result.start+Math.min(start+10,result.duration)).toFixed(2)
  loop=true
  seekTo(Math.max(0,+$('a').value-result.start))
  syncLoop()
  redraw()
}
audio.onended=()=>{
  const bounds=loopBounds()
  if(bounds){audio.currentTime=bounds[0];audio.play()}
}
audio.ontimeupdate=()=>{
  if(!result||+$('tempo').value===1)return
  checkLoop()
  updateTime()
}
function updateTime(){
  if(!result)return
  const time=currentTime()
  $('seek').value=time
  $('time').textContent=clock(time)+' / '+clock(result.duration)
  for(const track of tracks)track.marker.style.left=(time/result.duration*100)+'%'
}
$('adjust').onclick=()=>$('settings').scrollIntoView({behavior:'smooth'})
$('fullMix').onclick=()=>render(false)
$('nextPart').onclick=()=>{
  if(busy)return
  render(true,result.start+result.duration)
}
function updateListenMode(){
  const only=!$('practice').disabled&&tracks.every(t=>t.channels===1||t.mute)&&tracks.some(t=>t.channels===1&&!t.mute)
  $('practice').classList.toggle('on',only&&!tracks.some(t=>t.solo))
  $('blend').classList.toggle('on',tracks.every(t=>!t.mute&&!t.solo))
  for(const id of ['practice','blend'])$(id).setAttribute('aria-pressed',String($(id).classList.contains('on')))
}
for(const id of ['practice','blend']){
  $(id).onclick=()=>{
    const only=id==='practice'
    const muted=tracks.filter(t=>t.channels===1).every(t=>t.mute)
    for(const [i,t] of tracks.entries()){
      t.mute=only&&(t.channels!==1||(!muted&&t.mute))
      t.solo=false
      const buttons=$('tracks').children[i].querySelectorAll('button')
      buttons[0].classList.toggle('on',t.mute)
      buttons[1].classList.remove('on')
      buttons[0].setAttribute('aria-pressed',String(t.mute))
      buttons[1].setAttribute('aria-pressed','false')
    }
    schedule()
  }
}
function editList(){
  $('editList').replaceChildren()
  edits.forEach((e,i)=>{
    const row=document.createElement('div')
    row.className='row'
    row.textContent=range(e.start,e.end)+' · '+(e.track==='all'?'Tất cả bè':label(e.track))+' · '+(e.key<0?'Giữ giọng':keyName(e.key))+' · '+e.shift+' bán âm'
    const del=document.createElement('button')
    del.textContent='Bỏ'
    del.onclick=()=>{edits.splice(i,1);editList()}
    row.append(del)
    $('editList').append(row)
  })
  if(edits.length){
    const apply=document.createElement('button')
    apply.textContent='Tạo lại với các chỉnh sửa'
    apply.onclick=()=>render(preview)
    $('editList').append(apply)
  }
}
$('add').onclick=()=>{
  const start=+$('a').value,end=+$('b').value,shift=+$('shift').value
  if(start<result.start-.005||end>result.start+result.duration+.005||start>=end||!Number.isInteger(shift)||Math.abs(shift)>12||edits.length>=100){
    return show('Kiểm tra đoạn chọn và offset nguyên từ −12 đến +12.',true)
  }
  edits.push({start,end:Math.min(end,source.duration),shift,key:+$('localKey').value,track:$('target').value})
  editList()
}
function download(url,name){
  const a=document.createElement('a')
  a.href=url
  a.download=name
  a.click()
}
$('zip').onclick=()=>download('/zip/'+renderId,source.name+'_stems.zip')
function canExport(){
  const solo=tracks.some(t=>t.solo)
  if(tracks.some(t=>levels(t,solo).some(gain=>gain>0)&&t.peaks.some(p=>p>0)))return true
  $('notice').textContent='Bản phối đang im lặng. Bật ít nhất một track có âm thanh trước khi xuất.'
  $('notice').hidden=false
  $('notice').scrollIntoView({block:'nearest'})
  return false
}
async function exportMix(format){
  const solo=tracks.some(t=>t.solo)
  const name=source.name+'_mix.'+format
  const button=$(format)
  button.disabled=true
  try{
    const res=await request('/mix/'+renderId,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({format,levels:tracks.map(t=>levels(t,solo))})})
    const url=URL.createObjectURL(await res.blob())
    download(url,name)
    setTimeout(()=>URL.revokeObjectURL(url),30000)
  }catch(e){show(e.message,true)}
  finally{button.disabled=false}
}
$('wav').onclick=()=>{
  if(!canExport())return
  if(hosted)return exportMix('wav')
  remix()
  const url=URL.createObjectURL(mix)
  download(url,source.name+'_mix.wav')
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}
$('mp3').onclick=async()=>{
  if(!canExport())return
  if(hosted)return exportMix('mp3')
  $('mp3').disabled=true
  try{
    remix()
    const res=await request('/mp3/'+renderId,{method:'POST',body:mix})
    const url=URL.createObjectURL(await res.blob())
    download(url,source.name+'_mix.mp3')
    setTimeout(()=>URL.revokeObjectURL(url),30000)
  }catch(e){show(e.message,true)}
  finally{$('mp3').disabled=false}
}
artwork()
update()
async function resumeProject(){
  const params=new URLSearchParams(location.search)
  let savedSession
  try{savedSession=JSON.parse(sessionStorage.getItem('behat'))}catch{}
  const restoredTab=params.has('resume')?null:savedSession
  const id=params.get('resume')||restoredTab?.project
  const mixId=params.get('mix')||restoredTab?.renderId
  if(!/^[a-f0-9]{32}$/.test(id))return
  history.replaceState(null,'',location.pathname)
  changingProject=true
  update()
  show('Đang mở lại dự án…')
  $('stop').hidden=true
  try{
    const saved=await (await request('/job/'+id)).json()
    if(saved.state!=='done'||!saved.result?.peaks)throw new Error('Bản thu đã hết hạn.')
    openSource(saved.result,id)
    if(/^[a-f0-9]{32}$/.test(mixId)){
      const restored=await (await request('/job/'+mixId)).json()
      if(restored.state!=='done'||!restored.result?.tracks)throw new Error('Bản phối chưa sẵn sàng.')
      const names=restored.result.tracks.map(t=>t.name)
      $('separate').checked=names.includes('Nhac-nen')
      for(const row of voices){
        const id=row.dataset.id
        const selected=names.find(n=>n.split('_')[0]===id)
        row.querySelector('input').checked=Boolean(selected)
        if(selected?.includes('_')){
          const shift=Number(selected.split('_')[1].replace('st',''))
          $('controls-'+id).querySelector('.fixed').value=shift
          $('fixed').click()
        }
      }
      const gains=params.get('gains')?.split(',').map(Number)
      const pans=params.get('pans')?.split(',').map(Number)
      const settings=names.map((name,i)=>({
        name,volume:gains?.[i]>=0&&gains[i]<=120?gains[i]:undefined,
        pan:Math.abs(pans?.[i])<=100?pans[i]:undefined
      }))
      await loadMix(restored.result,mixId,undefined,restoredTab?.preview??(restored.result.duration<source.duration),restoredTab?.mixer||settings)
    }
    if(restoredTab){
      edits=restoredTab.edits||[]
      $('from').value=restoredTab.from
      $('to').value=restoredTab.to
      $('separate').checked=restoredTab.separate
      $('key').value=restoredTab.key
      $(restoredTab.mode==='fixed'?'fixed':'scale').click()
      for(const [i,row] of voices.entries()){
        const setting=restoredTab.voices[i]
        row.querySelector('input').checked=setting.selected
        $('controls-'+row.dataset.id).querySelectorAll('select').forEach((s,j)=>s.value=setting.values[j])
      }
      editList()
      if(result){
        if(restoredTab.loop)restoreLoop(restoredTab.a,restoredTab.b)
        if(restoredTab.tempo&&restoredTab.tempo!=='1'){
          $('tempo').value=restoredTab.tempo
          $('tempo').onchange()
        }
        seekTo(Math.min(result.duration,Math.max(0,restoredTab.position||0)))
      }
      redraw()
    }
    $('progress').hidden=true
  }catch(e){show(e.message,true);if(!source)remember()}
  finally{changingProject=false;update()}
  if(source&&restoredTab?.activeJob){
    shortRequest=Boolean(restoredTab.shortRequest)
    run(null,(data,id,signal)=>loadMix(data,id,signal,shortRequest),'render',restoredTab.activeJob)
  }else remember()
}
window.addEventListener('pagehide',remember)
if(!browserMode)resumeProject()

