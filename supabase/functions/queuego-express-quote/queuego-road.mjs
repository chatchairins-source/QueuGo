// Server-side QueueGo road routing. Reject failures and malformed route results.
export async function fetchQueueGoRoadLeg(from,to,{fetcher=fetch,signal}={}){
 const response=await fetcher('https://queuego-map-buriram.onrender.com/map-api/route',{
  method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({points:[{lat:from.lat,lon:from.lng},{lat:to.lat,lon:to.lng}],profile:'express'}),signal
 });
 if(!response.ok)throw Error('QueueGo road routing unavailable');
 const raw=await response.text();if(raw.length>4_000_000)throw Error('QueueGo road response too large');
 const body=JSON.parse(raw),route=body?.routes?.[0],coordinates=route?.geometry?.coordinates;
 if(body?.code!=='Ok'||body?.data?.engine!=='QueueGo/Valhalla'||route?.geometry?.type!=='LineString'||!Array.isArray(coordinates)||coordinates.length<2||!coordinates.every(p=>Array.isArray(p)&&p.length>=2&&Number.isFinite(p[0])&&Number.isFinite(p[1]))||!Number.isFinite(route.distance)||route.distance<=0||route.distance>1_000_000||!Number.isFinite(route.duration)||route.duration<=0||route.duration>86_400)throw Error('verified road route required');
 return {km:route.distance/1000,minutes:route.duration/60};
}
