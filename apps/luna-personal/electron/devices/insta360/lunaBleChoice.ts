type Candidate={deviceId:string,deviceName:string}

// Freeze the displayed choices, but resolve the user's answer against the latest scan.
export class LunaBleChoice {
  private current:Candidate[]=[]
  private shown:string[]|null=null
  update(devices:Candidate[]){
    this.current=devices.map(d=>({...d}))
    if(this.shown||!devices.length)return null
    this.shown=devices.map(d=>d.deviceId)
    return devices.map(d=>`${d.deviceName||'Camera'} (${d.deviceId})`)
  }
  answer(index:number){
    const id=this.shown?.[index];this.shown=[]
    return id&&this.current.filter(d=>d.deviceId===id).length===1?id:''
  }
}
