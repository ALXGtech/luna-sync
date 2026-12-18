import type {AppSettings, PersonalWifiBinding, PersonalWifiConsents} from '../src/shared/types/settings'

type State = Pick<AppSettings, 'personalWifiBinding' | 'personalWifiConsents'>

export function startupOwner<T>(read:()=>Promise<State>, readConnected:(binding:PersonalWifiBinding)=>Promise<T>) {
  let consumed=false
  return async () => {
    if(consumed)return null
    consumed=true
    const state=await read()
    return state.personalWifiBinding && wifiConsents(state).startup ? readConnected(state.personalWifiBinding) : null
  }
}

export function genericSettingsPatch(settings:Partial<AppSettings>) {
  const patch = {...settings}
  delete patch.personalWifiBinding
  delete patch.personalWifiConsents
  return patch
}

function matches(a?:PersonalWifiBinding, b?:PersonalWifiBinding) {
  return !!a && !!b && typeof a.adapter === 'string' && !!a.adapter.trim() &&
    typeof a.profile === 'string' && !!a.profile.trim() && a.adapter === b.adapter && a.profile === b.profile
}

export function wifiConsents(state:State):PersonalWifiConsents {
  const saved = state.personalWifiConsents
  if (!saved || !matches(state.personalWifiBinding, saved.binding)) return {startup:false, radio:false}
  return {startup:saved.startup === true, radio:saved.radio === true}
}

export function bindingPatch(state:State, binding:PersonalWifiBinding):State {
  const flags = matches(state.personalWifiBinding, binding) ? wifiConsents(state) : {startup:false, radio:false}
  return {personalWifiBinding:binding, personalWifiConsents:{binding, ...flags}}
}

export function consentPatch(state:State, expected:PersonalWifiBinding, key:unknown, value:unknown):State {
  const binding = state.personalWifiBinding
  if (!binding || !matches(binding, expected)) throw Error('Saved camera profile changed. Refresh Wi-Fi profiles.')
  if ((key !== 'startup' && key !== 'radio') || typeof value !== 'boolean') throw Error('Invalid camera preference.')
  return {personalWifiConsents:{binding, ...wifiConsents(state), [key]:value}}
}
