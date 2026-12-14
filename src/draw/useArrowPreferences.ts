import {useEffect,useState} from 'react';
import type {ArrowStyle} from './annotations';
export const arrowStyles=['hairline','thin-curve','double','sketch','solid','line','fine','curve','marker'] as const satisfies readonly ArrowStyle[];
type Preferences={style:ArrowStyle;color:string};
const key='flow.draw.arrow.v1';
const defaults:Preferences={style:'hairline',color:'#ff0000'};
function read():Preferences {
  try {
    const value=JSON.parse(localStorage.getItem(key)||'null');
    return {style:arrowStyles.includes(value?.style)?value.style:defaults.style,color:typeof value?.color==='string'&&/^#[0-9a-f]{6}$/i.test(value.color)?value.color:defaults.color};
  } catch {return defaults;}
}
export function useArrowPreferences(){
  const [p,set]=useState(read);
  useEffect(()=>{try{localStorage.setItem(key,JSON.stringify(p));}catch{}},[p]);
  return {arrowStyle:p.style,color:p.color,setArrowStyle:(style:ArrowStyle)=>set(p=>({...p,style})),setColor:(color:string)=>set(p=>({...p,color}))};
}
