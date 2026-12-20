import { startAuthentication, startRegistration, WebAuthnAbortService } from '@simplewebauthn/browser';
import type { SmartAccountConfig } from 'smart-account-kit';

type SetupOwnerIntent = Readonly<{ kind:'register' }> |
  Readonly<{ kind:'connect' | 'authorize'; credential:string }>;
type SetupWebAuthn = NonNullable<SmartAccountConfig['webAuthn']>;
type Ticket = {
  intent:SetupOwnerIntent;
  wallEnd:number;
  monoEnd:number;
  begun:boolean;
  completed:boolean;
};
const START_WINDOW_MS = 20000;
function need(ok: unknown): asserts ok { if (!ok) throw new Error('Owner ceremony unavailable'); }

// Bound the SDK's native entrypoint, not its result or verification. No provider substitution.
export function createSetupCeremonyGuard(signal: AbortSignal, checkOwnerAction: (intent:SetupOwnerIntent)=>void) {
  let active:Ticket | undefined, inNative:Ticket | undefined;
  signal.addEventListener('abort',()=>{
    active = undefined;
    if (inNative) WebAuthnAbortService.cancelCeremony();
  },{once:true});

  function enter(matches: (intent:SetupOwnerIntent)=>boolean): Ticket {
    const t = active;
    need(t && !t.begun && !signal.aborted && matches(t.intent));
    checkOwnerAction(t.intent);
    need(!signal.aborted && active === t && Date.now() < t.wallEnd && performance.now() < t.monoEnd);
    t.begun = true;
    inNative = t;
    return t;
  }
  function complete(t:Ticket) {
    need(!signal.aborted && active === t);
    t.completed = true;
  }

  const webAuthn:SetupWebAuthn = {
    async startRegistration(options) {
      const o = options.optionsJSON;
      need(!options.useAutoRegister && o.rp.id === 'localhost' &&
        o.authenticatorSelection?.authenticatorAttachment === 'platform' &&
        o.authenticatorSelection.residentKey === 'required' && o.authenticatorSelection.userVerification === 'required');
      const t = enter(intent=>intent.kind === 'register');
      try {
        const result = await startRegistration(options);
        complete(t);
        return result;
      } finally { inNative = undefined; }
    },
    async startAuthentication(options) {
      const o = options.optionsJSON, ids = o.allowCredentials;
      need(!options.useBrowserAutofill && o.rpId === 'localhost' && o.userVerification === 'required' &&
        ids?.length === 1 && ids[0].type === 'public-key');
      const t = enter(intent=>intent.kind !== 'register' && intent.credential === ids[0].id);
      try {
        const result = await startAuthentication(options);
        complete(t);
        return result;
      } finally { inNative = undefined; }
    },
  };
  return {
    webAuthn:Object.freeze(webAuthn),
    async run<T>(intent:SetupOwnerIntent, operation:()=>Promise<T>): Promise<T> {
      need(!signal.aborted && !active && !inNative);
      const t:Ticket = {intent:Object.freeze({...intent}),wallEnd:Date.now()+START_WINDOW_MS,
        monoEnd:performance.now()+START_WINDOW_MS,begun:false,completed:false};
      checkOwnerAction(t.intent);
      need(!signal.aborted);
      active = t;
      try {
        const result = await operation();
        need(!signal.aborted && active === t && t.completed);
        return result;
      } finally { if (active === t) active = undefined; }
    },
  };
}
