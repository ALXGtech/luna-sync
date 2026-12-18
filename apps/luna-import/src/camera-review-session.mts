import {review,simulate} from './camera-review.mts';

type Scene=Parameters<typeof review>[0];
type Selection=Parameters<typeof review>[1];
type Event={action:'preview'|'escape'|'enter'|'choose-delete'} |
  {action:'uncheck'|'protect-favorite',path:string} | {action:'confirm',fresh:Scene,acceptRisk?:boolean};

// Replay dialog actions on fixture evidence. Only confirm can create an intent journal.
export function reviewSession(scene:Scene,selection:Selection,events:Event[]){
  let summary=review(scene,selection),page:'Summary'|'Preview'|'Cancelled'|'Recorded'='Summary';
  let focus:'No'|'Delete'='No';
  let journal:Extract<ReturnType<typeof simulate>,{state:'Recorded'}>|null=null;
  let message='';
  const snapshot=()=>({page,focus,review:summary,message});
  const history=[snapshot()];
  for(const event of events){
    message='';
    if(page==='Preview'&&event.action==='protect-favorite'){
      const row=summary.rows.find(r=>r.path===event.path&&!r.reasons.length);
      if(!row)throw Error('Unknown or blocked preview item');
      scene={...scene,revision:scene.revision+1,files:scene.files.map(f=>f.path===row.path?{...f,favorite:true}:f)};
      summary=review(scene,summary.selection);
    }else if(page==='Preview'&&event.action==='uncheck'){
      if(!summary.rows.some(r=>r.path===event.path))throw Error('Unknown preview item');
      summary=review(scene,{...summary.selection,unchecked:[...summary.selection.unchecked,event.path]});
    }else if(page==='Preview'&&event.action==='escape')page='Summary';
    else if(page==='Summary'&&event.action==='preview'){page='Preview';focus='No'}
    else if(page==='Summary'&&(event.action==='escape'||(event.action==='enter'&&focus==='No')))page='Cancelled';
    else if(page==='Summary'&&event.action==='choose-delete'&&summary.count)focus='Delete';
    else if(page==='Summary'&&focus==='Delete'&&event.action==='confirm'){
      const count=summary.rows.filter(r=>r.requested&&!r.reasons.length).length;
      const result=simulate(summary,event.fresh,count,event.acceptRisk===true);
      summary=result.review;scene=event.fresh;focus='No';
      if(result.state==='Recorded'){journal=result;page='Recorded'}
      else message='Selection or copy status changed. Review again.';
    }else throw Error(`Invalid ${event.action} action on ${page} with focus ${focus}`);
    history.push(snapshot());
  }
  return {...snapshot(),history,journal};
}
