import type { Point } from './types';

/** Four-connected, exact RGBA flood fill using a span stack. */
export function floodFill(image:ImageData,{x,y}:Point, replacement:readonly number[]):boolean {
  const {width:w,height:h,data}=image;
  if(x<0||y<0||x>=w||y>=h)return false;
  const start=(y*w+x)*4, goal=[data[start],data[start+1],data[start+2],data[start+3]];
  if(goal.every((part,i)=>part===replacement[i]))return false;
  const same=(px:number,py:number)=>{
    const k=(py*w+px)*4;
    return goal[0]===data[k] && goal[1]===data[k+1] && goal[2]===data[k+2] && goal[3]===data[k+3];
  };
  const todo=[y*w+x];
  while(todo.length){
    const next=todo.pop()!, row=Math.floor(next/w), col=next%w;
    if(!same(col,row))continue;
    let left=col;
    while(left>0&&same(left-1,row))--left;
    let up=false,down=false;
    for(let i=left;i<w&&same(i,row);i++){
      const k=(row*w+i)*4;
      for(let j=0;j<4;j++)data[k+j]=replacement[j];
      const above=row>0&&same(i,row-1), below=row+1<h&&same(i,row+1);
      if(above&&!up)todo.push((row-1)*w+i);
      if(below&&!down)todo.push((row+1)*w+i);
      up=above;down=below;
    }
  }
  return true;
}

export function makeCanvas(width:number,height:number) {
  const c=document.createElement('canvas');
  c.width=width;c.height=height;
  return c;
}
export function encodeCanvas(c:HTMLCanvasElement,type='image/png',quality=.92):Promise<Blob> {
  return new Promise((resolve,reject)=>c.toBlob(blob=>blob?resolve(blob):reject(new Error('图像导出失败')),type,quality));
}
