import { useEffect, useRef, useState } from 'react';
import { Car, ExternalLink, TrainFront } from 'lucide-react';
import { googleItineraryRouteTimes, type ItineraryRouteEstimate as Estimate } from '../../lib/credentialBroker';
import { itineraryRouteLink, type ItineraryRouteLeg } from '../../lib/journeyTools';
import './itinerary-route-estimate.css';

type Result = {drive:Estimate|null;transit:Estimate|null};
type View = {key:string; result?:Result; error?:string};

const formatDuration=(seconds:number)=>{
  if(seconds<60) return '少於 1 分鐘';
  const minutes=Math.ceil(seconds/60), hours=Math.floor(minutes/60), rest=minutes%60;
  return hours ? `${hours} 小時${rest?' '+rest+' 分鐘':''}` : `${minutes} 分鐘`;
};
export function ItineraryRouteEstimate({leg,enabled,accountId,brokerUrl}:{
  leg:ItineraryRouteLeg; enabled:boolean; accountId:string; brokerUrl?:string;
}) {
  const {origin,destination,departureTime,tooEarly}=leg;
  const key=JSON.stringify([origin,destination,departureTime,accountId,brokerUrl]);
  const [view,setView]=useState<View|null>(null);
  const row=useRef<HTMLDivElement>(null);
  const active=enabled && !!accountId && !tooEarly;
  const status=active && view?.key===key ? view : null;
  useEffect(()=>{
    if(!active){setView(null);return;}
    const controller=new AbortController();
    let started=false;
    const run=()=>{
      if(started || controller.signal.aborted) return;
      started=true;
      void googleItineraryRouteTimes({credentialBrokerUrl:brokerUrl}, accountId,
        {origin,destination,...(departureTime ? {departureTime} : {})},controller.signal
      ).then(result=>{if(!controller.signal.aborted)setView({key,result});})
        .catch(error=>{
          if(!controller.signal.aborted)setView({key,error:error?.status===429?'今日查詢已達上限':error?.status===401 || error?.status===403 ? '此帳戶未開通估算' : '暫時未能查詢'});
        });
    };
    let observer:IntersectionObserver|undefined;
    if(row.current && typeof IntersectionObserver!=='undefined'){
      observer=new IntersectionObserver(entries=>{
        if(entries.some(entry=>entry.isIntersecting)){observer?.disconnect();run();}
      },{rootMargin:'120px 0px'});
      observer.observe(row.current);
    }else run();
    return ()=>{observer?.disconnect();controller.abort();};
  },[active,accountId,brokerUrl,origin,destination,departureTime,key]);
  const modes=([
    {id:'drive',mode:'driving',label:'自駕',Icon:Car},
    {id:'transit',mode:'transit',label:'公共交通',Icon:TrainFront},
  ] as const).map(item=>({...item,estimate:status?.result?.[item.id],href:itineraryRouteLink(origin,destination,item.mode)}));
  const basis=`${leg.plannedLabel || '以現在出發估算'} · 不計即時延誤`;
  const pending=enabled && (tooEarly?'未到可查詢日期':status?.error || (!status?.result ? '等候車程估算…' : ''));
  return <div ref={row} className="itinerary-route-estimate" aria-label={`${leg.originName} 到 ${leg.destinationName} 嘅通行時間`}>
    <p className="itinerary-route-estimate__title"><span>{leg.originName}</span><span aria-hidden="true">→</span><span>{leg.destinationName}</span></p>
    <div className="itinerary-route-estimate__modes">
      {modes.map(({id,label,Icon,estimate,href})=>
        <div key={id} className="itinerary-route-estimate__tile">
          <a className="itinerary-route-estimate__mode" href={href} target="_blank" rel="noopener noreferrer"
            title={estimate ? basis : undefined} aria-description={estimate ? basis : undefined}>
            <span><Icon size={14} aria-hidden="true"/>{label}</span>
            {estimate ? <strong>約 {formatDuration(estimate.seconds)}</strong> : status?.result ? <small>未有估算</small> : null}
          </a>
          {estimate && <a className="itinerary-route-estimate__attribution" href={estimate.sourceUrl || href}
            target="_blank" rel="noopener noreferrer" aria-label={`Google Maps ${label}資料來源`} title="Google Maps">
            <ExternalLink size={14} aria-hidden="true"/>
          </a>}
        </div>
      )}
    </div>
    {pending && <small className="itinerary-route-estimate__notice" role="status">{pending}</small>}
  </div>;
}
