const rgb=(value)=>value.length===9?value.slice(0,7):value
const alpha=(value)=>value.length===9?String(Number.parseInt(value.slice(7),16)/255):'1'
const paint=(attr,value)=>value==null?`${attr}="none"`:`${attr}="${rgb(value)}"${alpha(value)!=='1'?` ${attr}-opacity="${alpha(value)}"`:''}`
const xml=(s)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'})[c])
const coord=(x,y)=>x+' '+y

/** Only called with a validated drawing. Never accepts SVG supplied by a user. */
export function renderSvg(file,fontFamily) {
  const family=xml(fontFamily?fontFamily+', sans-serif':'sans-serif')
  const svg=[`<svg xmlns="http://www.w3.org/2000/svg" width="${file.width}" height="${file.height}" viewBox="0 0 ${file.width} ${file.height}" overflow="hidden">`]
  const background=file.background===undefined?'#ffffff':file.background
  if(background!==null)svg.push(`  <rect x="0" y="0" width="${file.width}" height="${file.height}" ${paint('fill',background)}/>`)
  for(const cmd of file.commands){
    if(cmd.kind==='text'){
      cmd.text.split('\n').forEach((line,i)=>{
        if(!line)return
        svg.push(`  <text x="${cmd.x}" y="${cmd.y+i*cmd.size*1.25}" font-family="${family}" font-size="${cmd.size}" dominant-baseline="text-before-edge" xml:space="preserve" ${paint('fill',cmd.color)}>${xml(line)}</text>`)
      })
      continue
    }
    const style=`${paint('stroke',cmd.stroke)} stroke-width="${cmd.width}" stroke-linecap="round" stroke-linejoin="round" ${paint('fill',cmd.fill)}`
    if(cmd.kind==='path'){
      svg.push(`  <polyline points="${cmd.points.map(p=>p.x+','+p.y).join(' ')}" ${style}/>`)
      continue
    }
    const {x1,y1,x2,y2}=cmd, x=Math.min(x1,x2),y=Math.min(y1,y2)
    const width=Math.abs(x2-x1),height=Math.abs(y2-y1)
    if(cmd.kind==='rect')svg.push(`  <rect x="${x}" y="${y}" width="${width}" height="${height}" ${style}/>`)
    else if(cmd.kind==='ellipse')svg.push(`  <ellipse cx="${x+width/2}" cy="${y+height/2}" rx="${width/2}" ry="${height/2}" ${style}/>`)
    else if(cmd.kind==='triangle')svg.push(`  <polygon points="${x+width/2},${y} ${x+width},${y+height} ${x},${y+height}" ${style}/>`)
    else {
      let d=`M${coord(x1,y1)} L${coord(x2,y2)}`
      if(cmd.kind==='arrow'){
        const angle=Math.atan2(y2-y1,x2-x1)
        const head=Math.min(Math.hypot(x2-x1,y2-y1),Math.max(12,cmd.width*3))
        const end=(delta)=>coord(x2-head*Math.cos(angle+delta),y2-head*Math.sin(angle+delta))
        d+=` M${end(-.52)} L${coord(x2,y2)} L${end(.52)}`
      }
      svg.push(`  <path d="${d}" ${style}/>`)
    }
  }
  return svg.concat('</svg>','').join('\n')
}
